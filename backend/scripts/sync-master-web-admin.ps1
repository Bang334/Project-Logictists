param()

$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new()
$projectRoot = [System.IO.Path]::GetFullPath((Join-Path $PSScriptRoot '../..'))
$stage = 'PREFLIGHT'
$backupStash = $null
$originalHead = $null
$masterHead = $null
$merged = $false
$restored = $false

function Read-Git {
    param([string[]]$Arguments)
    $output = & git @Arguments
    if ($LASTEXITCODE -ne 0) { throw ('GIT_READ_FAILED: ' + ($Arguments -join ' ')) }
    return (($output -join "`n").Trim())
}

Push-Location -LiteralPath $projectRoot
try {
    $root = Read-Git -Arguments @('rev-parse', '--show-toplevel')
    if ([System.IO.Path]::GetFullPath($root) -ne $projectRoot) { throw 'UNEXPECTED_REPOSITORY' }
    $branch = Read-Git -Arguments @('branch', '--show-current')
    if ($branch -ne 'feat/web-admin') { throw 'EXPECTED_BRANCH_FEAT_WEB_ADMIN' }
    $gitDirectory = Read-Git -Arguments @('rev-parse', '--absolute-git-dir')
    foreach ($entry in @('MERGE_HEAD', 'CHERRY_PICK_HEAD', 'REVERT_HEAD', 'rebase-merge', 'rebase-apply')) {
        if (Test-Path -LiteralPath (Join-Path $gitDirectory $entry)) { throw 'FINISH_EXISTING_GIT_OPERATION_FIRST' }
    }
    if (Read-Git -Arguments @('diff', '--name-only', '--diff-filter=U')) { throw 'EXISTING_UNRESOLVED_CONFLICTS' }
    $originalHead = Read-Git -Arguments @('rev-parse', 'HEAD')

    # Fetch first: authentication/network failure leaves local work untouched.
    $stage = 'FETCH_MASTER'
    & git fetch origin master
    if ($LASTEXITCODE -ne 0) { throw 'FETCH_MASTER_FAILED' }
    # Use exactly the commit fetched from master, even with a custom tracking refspec.
    $masterHead = Read-Git -Arguments @('rev-parse', 'FETCH_HEAD')
    & git merge-base --is-ancestor $masterHead HEAD
    $ancestorStatus = $LASTEXITCODE
    if ($ancestorStatus -notin @(0, 1)) { throw 'CANNOT_COMPARE_MASTER_HISTORY' }

    if ($ancestorStatus -eq 0) {
        [ordered]@{
            status = 'ALREADY_CONTAINS_LATEST_MASTER'
            branch = $branch
            head = $originalHead
            fetchedMaster = $masterHead
            localWorkPreserved = $true
            pushed = $false
        } | ConvertTo-Json -Depth 4
    } else {
        $dirty = Read-Git -Arguments @('status', '--porcelain=v1', '--untracked-files=all')
        if ($dirty) {
            $stage = 'PRESERVE_LOCAL_WORK'
            $message = 'preserve-web-admin-before-master-' + [DateTime]::UtcNow.ToString('yyyyMMddTHHmmssfffZ')
            # -u includes new source/docs/migrations, but excludes ignored .env and dependencies.
            # Keep this stash after apply; never pop/drop the recovery copy automatically.
            & git stash push --include-untracked --message $message
            if ($LASTEXITCODE -ne 0) { throw 'STASH_BACKUP_FAILED' }
            $backupStash = Read-Git -Arguments @('rev-parse', 'refs/stash')
            Write-Host ('Recovery stash (keep): ' + $backupStash) -ForegroundColor Cyan
            if (Read-Git -Arguments @('status', '--porcelain=v1', '--untracked-files=all')) {
                throw 'WORKTREE_CHANGED_AFTER_STASH_STOPPED_BEFORE_MERGE'
            }
        }

        $stage = 'MERGE_MASTER'
        # The user requested this merge. Only Git's merge commit may be created;
        # uncommitted web-admin work remains in the recovery stash at this point.
        & git merge --no-edit $masterHead
        if ($LASTEXITCODE -ne 0) { throw 'MASTER_MERGE_STOPPED_CHECK_CONFLICTS' }
        $merged = $true

        $stage = 'RESTORE_LOCAL_WORK'
        if ($backupStash) {
            & git stash apply --index $backupStash
            if ($LASTEXITCODE -ne 0) { throw 'LOCAL_WORK_RESTORE_STOPPED_CHECK_CONFLICTS' }
        }
        $restored = $true
        [ordered]@{
            status = 'MASTER_MERGED_LOCAL_WORK_RESTORED'
            branch = $branch
            previousHead = $originalHead
            head = (Read-Git -Arguments @('rev-parse', 'HEAD'))
            fetchedMaster = $masterHead
            recoveryStash = $backupStash
            localWorkRestored = $true
            pushed = $false
        } | ConvertTo-Json -Depth 4
    }
} catch {
    # Leave conflicts for review. Do not reset, clean, abort, discard, push, or retry a merge.
    $conflicts = @()
    try {
        $names = Read-Git -Arguments @('diff', '--name-only', '--diff-filter=U')
        if ($names) { $conflicts = @($names -split "`n") }
    } catch { Write-Warning 'Could not read conflict paths; inspect git status.' }
    [ordered]@{
        status = 'STOPPED_REQUIRES_REVIEW'
        stage = $stage
        error = $_.Exception.Message
        previousHead = $originalHead
        fetchedMaster = $masterHead
        recoveryStash = $backupStash
        masterMerged = $merged
        localWorkRestored = $restored
        conflictedFiles = $conflicts
        pushed = $false
    } | ConvertTo-Json -Depth 4
    exit 1
} finally {
    Pop-Location
}
