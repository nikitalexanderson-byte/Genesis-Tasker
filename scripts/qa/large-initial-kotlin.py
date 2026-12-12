"""Run the two migration components against an existing debug JVM class directory."""
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile

repo = Path(__file__).resolve().parents[2]
classes = Path(sys.argv[1]).resolve(strict=True)
output = Path(sys.argv[2]).resolve()
output.mkdir(parents=True, exist_ok=True)
if not (classes / "ru/genesis/calendar/security/E2eeScopeClient.class").is_file():
    raise ValueError("Expected android/app/build/intermediates/built_in_kotlinc/debug/compileDebugKotlin/classes")

cache = Path(os.environ.get("GRADLE_USER_HOME", Path.home() / ".gradle")) / "caches/modules-2/files-2.1"
java = shutil.which("java")
if os.environ.get("JAVA_HOME"):
    java = str(Path(os.environ["JAVA_HOME"]) / "bin" / ("java.exe" if os.name == "nt" else "java"))
if not java:
    raise RuntimeError("The Android project's JDK is required")
sdk = Path(os.environ["ANDROID_HOME"])
platforms = sorted(sdk.glob("platforms/android-*/android.jar"))
if not platforms:
    raise ValueError("No Android SDK platform found")
android = platforms[-1]

def jar(name):
    hits = list(cache.glob("*/*/*/*/" + name + ".jar"))
    if len(hits) != 1:
        raise ValueError("Expected one cached Gradle module: " + name)
    return hits[0]

def classpath(entries):
    return os.pathsep.join(map(str, entries))

def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()

def run(command, log):
    completed = subprocess.run(command, cwd=repo, capture_output=True, encoding="utf-8", errors="replace")
    log.write_text(completed.stdout + completed.stderr, encoding="utf-8")
    if completed.returncode:
        raise ValueError(f"{log.name} failed with {completed.returncode}")

stdlib = jar("kotlin-stdlib-2.2.10")
coroutines = jar("kotlinx-coroutines-core-jvm-1.10.2")
compiler = [jar(name) for name in ("kotlin-compiler-embeddable-2.2.10", "kotlin-daemon-embeddable-2.2.10",
            "kotlin-reflect-2.2.10", "kotlin-script-runtime-2.2.10", "annotations-13.0")] + [stdlib, coroutines]
runtime = [jar("json-20250517"), stdlib, coroutines, jar("junit-4.13.2"), jar("hamcrest-core-1.3"),
           jar("annotations-13.0"), jar("bcprov-jdk18on-1.87"), classes, android]
sources = [repo / "android/app/src/main/java/ru/genesis/calendar/security" / (f+".kt")
           for f in ("E2eeDirectory", "E2eeScopeClient", "E2eeFiles", "E2eeContentPlan", "E2eeRecordStorage",
                     "E2eeMigration", "E2eeMigrationStateCodec", "E2eeMigrationProductHistory", "E2eeMigrationOwnershipCatalogue",
                     "E2eeMigrationLocal", "E2eeMigrationSources", "E2eeStagedReconciliation", "E2eeSignedMigrationTransport",
                     "E2eeProductMigration", "E2eeProductMigrationController", "E2eeRetainedMigrationProof")]
sources += [repo / "android/app/src/test/java/ru/genesis/calendar/security" / (f+".kt")
            for f in ("E2eeScopeClientTest", "E2eeContentPlanTest", "E2eeMigrationTest")]
cases = ("E2eeScopeClientTest#signedInitialCatalogueReopensTheOriginalThroughFortyPages",
         "E2eeContentPlanTest#compareEveryUnicodeFileNameAcrossALargeLocalManifest",
         "E2eeScopeClientTest#pagedCatalogueRestoresHistoricalAttachmentAndLatestEditAfterColdReopen",
         "E2eeContentPlanTest#pagedLocalManifestRecoversTheReferenceAfterALostResponseAndRequiresEveryPage",
         "E2eeContentPlanTest#capacityFailureDuringPagedPublicationPreservesOriginalAndWritingJournal",
         "E2eeContentPlanTest#journalPageAndOutboxShareTheirTransactionAcrossDeliveryLoss",
         "E2eeContentPlanTest#exactReservedInspectionAccountsMissingWritingAndCompleteAttemptsWithoutWrites",
         "E2eeMigrationTest#cancellationResolvesBothPendingCommitOutcomesWithoutResendingIt")

with tempfile.TemporaryDirectory(dir=output) as tmp:
    temp = Path(tmp)
    fresh = temp / "classes"
    fresh.mkdir()
    run([java, "-Xmx1100m", "-cp", classpath(compiler), "org.jetbrains.kotlin.cli.jvm.K2JVMCompiler",
         "-jvm-target", "17", "-no-reflect", "-no-stdlib", "-Xfriend-paths="+str(classes), "-cp", classpath(runtime),
         "-d", str(fresh), *map(str,sources)], output/"kotlin-compile.log")
    runner = temp / "InitialTests.java"
    runner.write_text("""import org.junit.runner.*;
public class InitialTests {
    public static void main(String[] args) throws Exception {
        for (String id : args) {
            String[] parts = id.split("#", 2);
            Class<?> type = Class.forName("ru.genesis.calendar.security." + parts[0]);
            Result result = new JUnitCore().run(Request.method(type, parts[1]));
            if (!result.wasSuccessful() || result.getRunCount() != 1) {
                for (var failure : result.getFailures()) failure.getException().printStackTrace();
                System.exit(1);
            }
            System.out.println("PASS " + id);
        }
    }
}""", encoding="utf-8")
    run([java, "-Xmx640m", "--class-path", classpath([fresh, *runtime]), str(runner), *cases], output/"junit.log")
# Class file identities allow review of the unchanged surrounding compiled code.
tree = hashlib.sha256()
count = 0
for path in sorted(classes.rglob("*.class")):
    tree.update(path.relative_to(classes).as_posix().encode() + b"\0" + bytes.fromhex(digest(path)))
    count += 1
(output/"jvm.json").write_text(json.dumps({
    "platform":"JVM with real JCA and memory record storage/transport, focused offline compilation",
    "methods":cases, "recompiledInputs":{p.relative_to(repo).as_posix():digest(p) for p in sources},
    "neighborClassDirectory":str(classes), "neighborClassTreeSha256":tree.hexdigest(), "neighborClassFiles":count,
    "jars":{p.name:digest(p) for p in set(compiler+runtime) if p.is_file()},
    "testLogSha256":digest(output/"junit.log")},indent=2)+"\n", encoding="utf-8")
print("PASS", len(cases), "focused JVM tests")
