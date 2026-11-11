'use strict';

const { execFile } = require('node:child_process');
const path = require('node:path');

// Tests call this only on a freshly created, dedicated temporary directory.
async function secureTestTempRoot(root, { broaden = false } = {}) {
    if (process.platform !== 'win32') return;
    const script = String.raw`
$ErrorActionPreference = 'Stop'
Import-Module (Join-Path $PSHOME 'Modules\Microsoft.PowerShell.Security\Microsoft.PowerShell.Security.psd1')
$acl = if ($env:SGTCA_TEST_ACL_BROADEN -eq '1') { Get-Acl -LiteralPath $env:SGTCA_TEST_ACL_TARGET } else { New-Object System.Security.AccessControl.DirectorySecurity }
$sid = [System.Security.Principal.WindowsIdentity]::GetCurrent().User
if ($env:SGTCA_TEST_ACL_BROADEN -ne '1') {
    $acl.SetOwner($sid)
    $acl.SetAccessRuleProtection($true, $false)
}
foreach ($trustee in @($sid.Value, 'S-1-5-18', 'S-1-5-32-544')) {
    $identity = New-Object System.Security.Principal.SecurityIdentifier($trustee)
    $rule = New-Object System.Security.AccessControl.FileSystemAccessRule($identity, 'FullControl', 'ContainerInherit,ObjectInherit', 'None', 'Allow')
    $acl.AddAccessRule($rule)
}
if ($env:SGTCA_TEST_ACL_BROADEN -eq '1') {
    $identity = New-Object System.Security.Principal.SecurityIdentifier('S-1-5-32-545')
    $rule = New-Object System.Security.AccessControl.FileSystemAccessRule($identity, 'ReadAndExecute', 'ContainerInherit,ObjectInherit', 'None', 'Allow')
    $acl.AddAccessRule($rule)
}
[System.IO.Directory]::SetAccessControl($env:SGTCA_TEST_ACL_TARGET, $acl)
`;
    await new Promise((resolve, reject) => execFile(path.win32.join(process.env.SystemRoot,
        'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
    ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', script], {
        windowsHide: true, shell: false, timeout: 5000, maxBuffer: 65536,
        env: { ...process.env, SGTCA_TEST_ACL_TARGET: root, SGTCA_TEST_ACL_BROADEN: broaden ? '1' : '0' }
    }, (error) => error ? reject(new Error('synthetic_temp_acl_setup_failed')) : resolve()));
}

module.exports = { secureTestTempRoot };
