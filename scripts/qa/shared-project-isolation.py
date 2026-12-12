"""Exercise normal HTTP operations in synthetic projects with mixed storage modes."""
import http.cookiejar
import json
import os
from pathlib import Path
import socket
import sys
import subprocess
import tempfile
import time
import urllib.error
import urllib.request
import urllib.parse
import uuid

ROOT = Path(__file__).resolve().parents[2]
PHP = os.environ.get("GENESIS_QA_PHP", "php")
PHP_ARGS = [PHP, "-d", "disable_functions=curl_exec,mail"]


def run():
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        port = sock.getsockname()[1]
    origin = f"http://127.0.0.1:{port}"
    run_id = "neighbor-" + uuid.uuid4().hex[:12]
    with tempfile.TemporaryDirectory(prefix="genesis-neighbor-test-") as temp:
        fixture = Path(temp, "fixture")
        subprocess.run(PHP_ARGS + ["scripts/qa/backend-fixture.php", f"--dir={fixture.as_posix()}",
                       f"--origin={origin}", f"--run-id={run_id}", "--e2ee"], cwd=ROOT, check=True, stdout=subprocess.DEVNULL)
        env = dict(os.environ, GENESIS_FULL_QA="isolated", GENESIS_FULL_QA_DIR=fixture.as_posix())
        server = subprocess.Popen(PHP_ARGS + ["-S", f"127.0.0.1:{port}", "scripts/qa/backend-router.php"],
                                  cwd=ROOT, env=env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        try:
            for _ in range(100):
                try:
                    with urllib.request.urlopen(origin + "/api/qa/identity", timeout=1) as resp:
                        if json.load(resp)["runId"] == run_id:
                            break
                except urllib.error.URLError:
                    time.sleep(.05)
            else:
                raise RuntimeError("Owned PHP fixture did not start")

            def session(tier):
                opener = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(http.cookiejar.CookieJar()))
                headers = {"Content-Type": "application/json", "Origin": origin}

                def api(path, body=None, method=None, expected_error=None):
                    req = urllib.request.Request(origin + "/api/" + path,
                         data=None if body is None else json.dumps(body).encode(), headers=headers, method=method)
                    try:
                        with opener.open(req, timeout=30) as resp:
                            return json.load(resp)
                    except urllib.error.HTTPError as error:
                        payload = json.load(error)
                        if error.code == expected_error:
                            return payload
                        code = payload.get("error")
                        raise RuntimeError(f"{req.get_method()} {path.split('?')[0]} returned {error.code} ({code})") from None
                api("qa/login?tier=" + tier)
                headers["X-CSRF-Token"] = api("session")["csrf"]
                return api

            owner = session("business")
            overlap = session("premium4life")
            ordinary = session("premium")
            space = owner("shared/spaces", {"title":"Synthetic space"})["space"]["id"]
            base = f"shared/spaces/{space}"
            label = owner(base+"/labels",{"title":"Ordinary workspace label"})["label"]
            category = owner(base+"/project-categories",{"title":"Ordinary workspace category"})["category"]
            private_space = owner("shared/spaces", {"title":"Separate restricted workspace"})["space"]["id"]
            a, b = [owner(base + "/projects", {"title":"Synthetic " + name})["project"]["id"] for name in ("A","B")]
            owner(base + "/projects", {"title":"Synthetic inherited project", "parentId":a})
            for project in (a,b):
                snap = owner(f"shared/projects/{project}")
                owner(f"shared/projects/{project}/tasks", {"title":"Synthetic task", "statusId":snap["statuses"][0]["id"]})

            for project,name in [(a,"A"),(b,"B")]:
                note=owner(f"shared/projects/{project}/comments",{"body":"Discussion in "+name,"mentionIds":[]})["comments"]
                assert note[-1]["body"] == "Discussion in "+name
            before = owner(f"shared/projects/{b}")["tasks"][0]
            before_id = str(uuid.uuid4())
            before_edit = {"requestId":before_id,"expectedRevision":before["revision"],"description":"Ordinary pre-transition update"}
            original_task = owner(f"shared/projects/{b}/tasks/{before['id']}",before_edit)["task"]
            moved = owner(f"shared/projects/{b}/tasks",{"title":"Historical transfer","statusId":before["statusId"]})["task"]
            a_status = owner(f"shared/projects/{a}")["statuses"][0]["id"]
            owner(f"shared/projects/{b}/tasks/{moved['id']}/move",{"destinationProjectId":a,"statusId":a_status,
                  "position":0,"expectedRevision":moved["revision"],"requestId":str(uuid.uuid4())})
            # Synthetic fixture state only. Signed migration, recovery and vault readback
            # have separate acceptance protocols. No keys are required for these HTTP reads.
            setup = """
define('GENESIS_LOCAL_TEST_CONFIG',getenv('GENESIS_FULL_QA_DIR').'/config.php');
require 'server/src/bootstrap.php';
$db=genesisDb();
[$space,$a,$b,$run]=array_slice($argv,1);
$owner='qa-'.$run.'-business';$both='qa-'.$run.'-premium4life';$other='qa-'.$run.'-premium';
$db->prepare("UPDATE users SET subscription_plan='business',subscription_valid_until='2035-01-01T00:00:00Z' WHERE id=?")->execute([$other]);
foreach([$both,$other] as $user)$db->prepare("INSERT INTO shared_space_members(space_id,user_id,role,joined_at) VALUES(?,?,'member',?)")->execute([$space,$user,genesisNow()]);
foreach([[$a,$both],[$b,$both],[$b,$other]] as [$project,$user])$db->prepare("INSERT INTO shared_project_members(project_id,user_id,role,joined_at) VALUES(?,?,'member',?)")->execute([$project,$user,genesisNow()]);
$db->prepare("INSERT INTO e2ee_scopes(scope_id,owner_id,kind,resource_id,state,directory_revision,crypto_epoch,security_epoch,key_id,generation,recovery_signing_key,recovery_receiving_key,recovery_kit,recovery_capsule,checkpoint_hash,created_at,updated_at)
 VALUES(?,?,'project',?,'active',1,1,1,'fixture',1,'fixture','fixture','{}','{}','fixture',?,?)")->execute(['scope-'.$a,$owner,$a,genesisNow(),genesisNow()]);
"""
            subprocess.run(PHP_ARGS + ["-r",setup,space,a,b,run_id], env=env, cwd=ROOT, check=True)
            old_receipt = owner(f"shared/projects/{b}/task-write-receipts/{before_id}")["receipt"]
            old_replay = owner(f"shared/projects/{b}/tasks/{before['id']}",before_edit)["task"]
            assert old_receipt == old_replay["writeReceipt"] and old_receipt["acceptedRevision"] == original_task["revision"]
            checks = ["a pre-cutover ordinary task receipt remains readable and resolves without replaying the old task snapshot"]
            for name, api in [("owner",owner),("overlap",overlap),("ordinary",ordinary)]:
                assert api(f"shared/projects/{b}/storage-mode")["mode"] == "legacy"
                assert api(f"shared/projects/{b}/comments")["comments"][-1]["body"] == "Discussion in B"
                snapshot = api(f"shared/projects/{b}")
                assert snapshot["project"]["id"] == b and len(snapshot["tasks"]) == 1
                assert {r["id"] for r in api(base + "/projects")["projects"] if not r["isInbox"]} == {b}
                index = api(f"shared/storage-index?collection=projects&spaceId={space}")
                assert index["collection"] == "projects" and index["spaceId"] == space
                assert {r["id"] for r in index["rows"] if not r["isInbox"]} == {b}
                tree = api(f"shared/storage-index?collection=space-layout&spaceId={space}")
                assert tree["available"] and {row["id"] for row in tree["rows"]} == {row["id"] for row in index["rows"]}
                assert all(set(row) == {"id","parentId"} for row in tree["rows"])
                for collection, item in [("space-labels",label),("space-categories",category)]:
                    result = api(f"shared/storage-index?collection={collection}&spaceId={space}")
                    assert result["available"] and item in result["rows"] and result["spaceId"] == space
                projection = api(f"shared/storage-index?collection=search&spaceId={space}&page=0")
                assert projection["available"] and projection["page"] == 0 and not projection["more"]
                assert {r["id"] for r in projection["projects"] if not r["isInbox"]} == {b}
                assert {r["projectId"] for r in projection["tasks"]} == {b}
                page = api("shared/storage-index?collection=tasks&page=0")
                assert page["page"] == 0 and not page["more"] and len(page["tasks"]) == 1
                assert page["tasks"][0]["projectId"] == b and page["tasks"][0]["spaceId"] == space
                assert page["tasks"][0]["id"] == snapshot["tasks"][0]["id"] and page["tasks"][0]["statusId"] == snapshot["tasks"][0]["statusId"]
                activity = api("shared/storage-index?collection=activity")
                assert {r["id"] for r in activity["projects"] if not r["isInbox"]} == {b}
                assert sum(r["tasks"] for r in activity["projects"]) == 1
                assert all(row["projectId"] == b for row in activity["notifications"])
                results = api(base + "/search?q=Synthetic")
                assert {r["id"] for r in results["projects"]} == {b}
                assert {r["projectId"] for r in results["tasks"]} == {b}
                overview = api("shared/overview")["overview"]
                assert overview["projects"] == 1 and overview["tasks"] == 1
                assert {r["projectId"] for r in api("shared/task-lists")["lists"]} == {b}
                events = api(f"shared/projects/{b}/activity")["events"]
                assert events and all(row.get("taskId") != moved["id"] and row.get("objectId") != moved["id"] for row in events)
                items = api("shared/inbox")["notifications"]
                assert all(row["projectId"] == b for row in items)
                if name != "owner":
                    assert items
                checks.append(name + " snapshot/list/search/counts/activity/inbox")
            assert owner(f"shared/projects/{a}/storage-mode")["mode"] == "protected"
            for api in (owner,overlap):
                assert api(f"shared/projects/{a}",expected_error=409)["error"] == "E2EE_UPGRADE_REQUIRED"
            assert "error" in ordinary(f"shared/projects/{a}",expected_error=404)
            for api in (owner,overlap):
                assert api(f"shared/projects/{a}/comments",expected_error=409)["error"] == "E2EE_UPGRADE_REQUIRED"
                assert api(f"shared/projects/{a}/comments",{"body":"Unsent legacy discussion"},expected_error=409)["error"] == "E2EE_UPGRADE_REQUIRED"
            assert "error" in ordinary(f"shared/projects/{a}/comments",expected_error=404)
            comment=overlap(f"shared/projects/{b}/comments",{"body":"Ordinary B discussion after cutover","mentionIds":[]})["comments"][-1]
            assert ordinary(f"shared/projects/{b}/comments")["comments"][-1] == comment
            board_id=next(row["id"] for row in owner(f"shared/projects/{b}")["statuses"] if not row.get("isChaos"))
            board_comment=owner(f"shared/projects/{b}/comments",{"body":"Ordinary board discussion","boardId":board_id})["comments"][-1]
            assert ordinary(f"shared/projects/{b}/comments?board={board_id}")["comments"][-1] == board_comment
            assert board_comment not in ordinary(f"shared/projects/{b}/comments")["comments"]
            checks.append("B discussion after A cutover, separate B reader, protected A comments fenced")
            checks.append("direct A read requires protected transport for members and preserves the outsider denial")
            task = overlap(f"shared/projects/{b}")["tasks"][0]
            task_route = f"shared/projects/{b}/tasks/{task['id']}"
            operation = str(uuid.uuid4())
            draft = {"expectedRevision":task["revision"],"requestId":operation,"title":"Edit by ordinary overlapping member","description":"Synthetic body"}
            accepted = overlap(task_route,draft)["task"]
            receipt = overlap(f"shared/projects/{b}/task-write-receipts/{operation}")["receipt"]
            assert receipt == accepted["writeReceipt"] and receipt["acceptedRevision"] == task["revision"]+1
            replay = overlap(task_route,draft)["task"]
            assert replay["revision"] == accepted["revision"] and replay["writeReceipt"] == receipt
            updated = ordinary(task_route,{"expectedRevision":replay["revision"],"requestId":str(uuid.uuid4()),"description":"Second member edit"})["task"]
            replay_after_peer = overlap(task_route,draft)["task"]
            assert replay_after_peer["revision"] == updated["revision"] and replay_after_peer["description"] == "Second member edit"
            assert replay_after_peer["writeReceipt"] == receipt and ordinary(task_route)["task"]["title"] == draft["title"]
            checks.append("ordinary B task edit, durable acknowledgement, lost-response replay and read after a concurrent editor")
            result = owner(f"shared/projects/{b}", {"expectedRevision":snapshot["project"]["revision"], "title":"Edited B"},"PATCH")
            assert overlap(f"shared/projects/{b}")["project"]["title"] == result["project"]["title"] == "Edited B"
            checks.append("owner updates B and overlap reads committed revision")
            owner(f"shared/projects/{b}/members/qa-{run_id}-premium4life", {"role":"manager"}, "PATCH")
            promoted = overlap(f"shared/projects/{b}")["project"]
            assert promoted["role"] == "manager" and promoted["permissions"]["manageProjects"]
            overlap(f"shared/projects/{b}", {"expectedRevision":promoted["revision"], "title":"Manager edit"}, "PATCH")
            assert ordinary(f"shared/projects/{b}")["project"]["title"] == "Manager edit"
            checks.append("B role change followed by edit and ordinary member readback")
            if "--browser" in sys.argv:
                subprocess.run(["node","scripts/qa/shared-project-isolation-web.mjs",str(port),space,b,task["id"]],
                               cwd=ROOT,check=True)
                checks.append("compiled Chromium UI in three clean browser contexts")
            owner(f"shared/projects/{b}/members/qa-{run_id}-premium4life", {"role":"viewer"}, "PATCH")
            assert overlap(f"shared/projects/{b}")["project"]["role"] == "viewer"
            assert overlap(f"shared/projects/{b}/task-write-receipts/{operation}")["receipt"] == receipt
            assert overlap(task_route,draft)["task"]["writeReceipt"] == receipt
            checks.append("exact committed replay and receipt remain readable after role change to viewer")
            verify_audit = """
define('GENESIS_LOCAL_TEST_CONFIG',getenv('GENESIS_FULL_QA_DIR').'/config.php');
require 'server/src/bootstrap.php';
$db=genesisDb();[$project,$task,$actor,$id,$revision,$expected]=array_slice($argv,1);
$q=$db->prepare("SELECT COUNT(*) FROM shared_audit_events WHERE project_id=? AND object_id=? AND actor_id=? AND action='task.updated'");
$q->execute([$project,$task,$actor]);if((int)$q->fetchColumn()!==(int)$expected)exit(1);
$q=$db->prepare("SELECT COUNT(*) FROM shared_task_write_receipts WHERE project_id=? AND task_id=? AND user_id=? AND request_id=? AND accepted_revision=?");
$q->execute([$project,$task,$actor,$id,$revision]);if((int)$q->fetchColumn()!==1)exit(1);
"""
            subprocess.run(PHP_ARGS+["-r",verify_audit,b,task["id"],f"qa-{run_id}-premium4life",operation,
                           str(receipt["acceptedRevision"]),"2" if "--browser" in sys.argv else "1"],env=env,cwd=ROOT,check=True)
            checks.append("one audit and one accepted revision for repeated request")
            owner(f"shared/projects/{b}/members/qa-{run_id}-premium", {"role":"manager"}, "PATCH")
            current = ordinary(task_route)["task"]
            ordinary(task_route,{"expectedRevision":current["revision"],"retentionDays":30},"DELETE")
            removed = overlap(task_route,draft,expected_error=409)
            assert removed == {"error":"SHARED_TASK_RECEIPT_COMMITTED","details":receipt}
            assert overlap(f"shared/projects/{b}/task-write-receipts/{operation}")["receipt"] == receipt
            checks.append("technical receipt after recoverable deletion, no former task content returned")
            active_scope_fixture = """
define('GENESIS_LOCAL_TEST_CONFIG',getenv('GENESIS_FULL_QA_DIR').'/config.php');
require 'server/src/bootstrap.php';
$db=genesisDb();[$actor,$kind,$resource]=array_slice($argv,1);
$db->prepare("INSERT INTO e2ee_scopes(scope_id,owner_id,kind,resource_id,state,directory_revision,crypto_epoch,security_epoch,key_id,generation,recovery_signing_key,recovery_receiving_key,recovery_kit,recovery_capsule,checkpoint_hash,created_at,updated_at)
 VALUES(?,?,?,?,'active',1,1,1,'fixture',1,'fixture','fixture','{}','{}','fixture',?,?)")->execute([$kind.':'.$resource,$actor,$kind,$resource,genesisNow(),genesisNow()]);
"""
            subprocess.run(PHP_ARGS+["-r",active_scope_fixture,f"qa-{run_id}-premium","personal",f"qa-{run_id}-premium"],cwd=ROOT,env=env,check=True)
            assert ordinary(f"shared/projects/{b}/comments")["comments"][-1] == comment
            private_actor_note=ordinary(f"shared/projects/{b}/comments",{"body":"B by personally encrypted member"})["comments"][-1]
            assert overlap(f"shared/projects/{b}/comments")["comments"][-1] == private_actor_note
            index = ordinary("shared/storage-index?collection=tasks&page=0")
            assert index["tasks"] == [] and b in {row["id"] for row in index["projects"]}
            unscoped_filter = urllib.parse.urlencode({"filter":json.dumps({"projectIds":[b]})})
            assert ordinary("shared/tasks?"+unscoped_filter,expected_error=409)["error"] == "E2EE_UPGRADE_REQUIRED"
            checks.append("synthetic personally active B-only member reads the bounded index and uses the client for filters")
            for collection in ("space-layout","space-labels","space-categories"):
                route=f"shared/storage-index?collection={collection}&spaceId="
                assert "error" in ordinary(route+private_space,expected_error=404)
                assert ordinary(route+space)["available"]
            subprocess.run(PHP_ARGS+["-r",active_scope_fixture,f"qa-{run_id}-business","space",space],cwd=ROOT,env=env,check=True)
            for collection in ("space-layout","space-labels","space-categories"):
                result=owner(f"shared/storage-index?collection={collection}&spaceId={space}")
                assert result["available"] is False and result["rows"] == []
            checks.append("workspace labels, categories and filtered project ids for three accounts, retained personal privacy, protected space and membership checks")
            print(json.dumps({"result":"PASS","scenarios":checks,"fixture":"SQLite synthetic active-state row; actual PHP HTTP"},indent=2))
        finally:
            server.terminate()
            server.wait(timeout=10)


if __name__ == "__main__":
    run()

