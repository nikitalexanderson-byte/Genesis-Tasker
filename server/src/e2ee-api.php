<?php
declare(strict_types=1);
require_once __DIR__ . '/e2ee-policy.php';
require_once __DIR__ . '/e2ee-store.php';
require_once __DIR__ . '/e2ee-enrollment.php';

function genesisE2eeRoute(string $method,string $path): never
{
    $owner=genesisRequireUserId();
    header('Cache-Control: no-store');
    genesisConsumeApiBudget($owner,'e2ee-v1',600,128*1024*1024,(int)($_SERVER['CONTENT_LENGTH']??0));
    if($method==='GET'&&$path==='e2ee/v1/status') {
        // ACL-only candidates need technical discovery before their first
        // approved device exists. This grants neither a pin nor a key capsule.
        $known="(s.owner_id=:actor OR EXISTS(SELECT 1 FROM e2ee_devices d WHERE d.scope_id=s.scope_id AND d.user_id=:actor AND d.revoked=0))";
        $q=genesisDb()->prepare("SELECT scope_id AS scopeId,kind,resource_id AS resourceId,state,$known AS known FROM e2ee_scopes s WHERE $known
          OR (s.kind='space' AND EXISTS(SELECT 1 FROM shared_space_members m WHERE m.space_id=s.resource_id AND m.user_id=:actor))
          OR (s.kind='project' AND (EXISTS(SELECT 1 FROM shared_project_members m WHERE m.project_id=s.resource_id AND m.user_id=:actor)
            OR EXISTS(SELECT 1 FROM shared_projects p JOIN shared_space_members m ON m.space_id=p.space_id WHERE p.id=s.resource_id AND m.user_id=:actor))) ORDER BY scope_id");
        $q->execute(['actor'=>$owner]);$candidates=$q->fetchAll();$q->closeCursor();$scopes=[];
        foreach($candidates as $row){if(!(int)$row['known'])try{genesisE2eeAccess($owner,$row['kind'],$row['resourceId'],'read');}
            catch(GenesisSharedAccessException|GenesisResourceLimitException $error){if(in_array($error->status,[403,404],true))continue;throw$error;}
            unset($row['known']);$scopes[]=$row;}
        if(count($scopes)>4096)throw new GenesisResourceLimitException(409,'E2EE_SCOPE_DIRECTORY_LIMIT');
        genesisJson(['pilotAllowed'=>genesisE2eeEnrollmentAllowed($owner, genesisConfig()),'scopes'=>$scopes,'cryptoProtocol'=>1]);
    }
    if($method!=='POST')genesisJson(['error'=>'METHOD_NOT_ALLOWED'],405);
    genesisRequireCsrf();$body=genesisReadJson();
    if(in_array($path,['e2ee/v1/bootstrap','e2ee/v1/enrollment-bootstrap'],true)) {
        genesisJson(genesisE2eeBootstrap($owner,$body,'genesisE2eeAuthorizeEnrollment'));
    }
    $binding=(string)($_SESSION['auth_login_id']??'');
    if(strlen($binding)<16)throw new GenesisResourceLimitException(401,'E2EE_REAUTH_REQUIRED');
    if ($path==='e2ee/v1/recovery-replace') {
        require_once __DIR__.'/e2ee-recovery-replacement.php';
        genesisJson(genesisCommitRecoveryReplacement($owner,$body,'genesisE2eeAuthorizeEnrollment'));
    }
    if(in_array($path,['e2ee/v1/membership-atomic-commit','e2ee/v1/membership-atomic-receipt','e2ee/v1/membership-atomic-receipt-page','e2ee/v1/membership-atomic-preview'],true)){
        require_once __DIR__.'/e2ee-membership-atomic-apply.php';
        genesisJson(match($path){'e2ee/v1/membership-atomic-commit'=>genesisMembershipAtomicCommit($owner,$body,$binding),
            'e2ee/v1/membership-atomic-receipt'=>genesisMembershipAtomicReceipt($owner,$body),'e2ee/v1/membership-atomic-receipt-page'=>genesisMembershipAtomicReceipt($owner,$body,true),
            'e2ee/v1/membership-atomic-preview'=>genesisMembershipAtomicPreview($owner,$body)});
    }
    if(in_array($path,['e2ee/v1/membership-atomic-begin','e2ee/v1/membership-atomic-page','e2ee/v1/membership-atomic-status','e2ee/v1/membership-atomic-cancel','e2ee/v1/membership-atomic-seal'],true)){
        require_once __DIR__.'/e2ee-membership-atomic-stage.php';
        genesisJson(match($path){'e2ee/v1/membership-atomic-begin'=>genesisMembershipAtomicBegin($owner,$body),
            'e2ee/v1/membership-atomic-page'=>genesisMembershipAtomicStagePage($owner,$body),'e2ee/v1/membership-atomic-status'=>genesisMembershipAtomicStatus($owner,$body),
            'e2ee/v1/membership-atomic-cancel'=>genesisMembershipAtomicCancel($owner,$body),'e2ee/v1/membership-atomic-seal'=>genesisMembershipAtomicSeal($owner,$body)});
    }
    if(in_array($path,['e2ee/v1/membership-state','e2ee/v1/membership-graph','e2ee/v1/membership-preview','e2ee/v1/membership'],true)){
        require_once __DIR__.'/e2ee-membership.php';
        genesisJson(match($path){'e2ee/v1/membership-state'=>genesisE2eeMembershipState($owner,$body),'e2ee/v1/membership-graph'=>genesisE2eeMembershipGraph($owner,$body),'e2ee/v1/membership-preview'=>genesisE2eeMembershipPreview($owner,$body),
            'e2ee/v1/membership'=>genesisE2eeMembershipBatch($owner,$body,$binding)});
    }
    if(in_array($path,['e2ee/v1/command','e2ee/v1/enrollment-command'],true)) {
        if ($path==='e2ee/v1/enrollment-command' && !in_array($body['command']['action']??null,['resource-create-prepare','migration-start'],true))
            throw new InvalidArgumentException('E2EE_INVALID_COMMAND');
        genesisJson(genesisE2eeExecute($owner,$body,$binding,'genesisE2eeAuthorizeEnrollment'));
    }
    if($path==='e2ee/v1/read')genesisJson(genesisE2eeRead($owner,$body,$binding));
    if($path==='e2ee/v1/challenge') {
        $fields=['scopeId','deviceId','keys'];$input=['deviceId'=>$body['deviceId']??null,'keys'=>$body['keys']??null];
        if(array_key_exists('requestId',$body)){$fields[]='requestId';$input['requestId']=$body['requestId'];}
        genesisE2eeExactFields($body,$fields);
        genesisJson(genesisE2eeCreateChallenge($owner,genesisE2eeIdentifier($body['scopeId']),$binding,$input));
    }
    if($path==='e2ee/v1/directory') genesisJson(genesisE2eeDirectoryResponse($owner,$body));
    if($path==='e2ee/v1/source') {
        genesisE2eeExactFields($body,['scopeId']);$scope=genesisE2eeScope($owner,genesisE2eeIdentifier($body['scopeId']));
        genesisE2eeRequireDirectoryProtocol($scope);
        genesisJson(['sourceHash'=>genesisE2eeSourceHash(genesisDb(),$scope)]);
    }
    genesisJson(['error'=>'NOT_FOUND'],404);
}
