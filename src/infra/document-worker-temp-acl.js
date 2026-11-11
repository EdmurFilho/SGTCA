'use strict';

const { execFile } = require('node:child_process');
const path = require('node:path');

const FULL_CONTROL = 2032127;
const SID = /^S-1-(?:[0-9]+-)*[0-9]+$/;
const SCRIPT = String.raw`
$ErrorActionPreference = 'Stop'
Import-Module (Join-Path $PSHOME 'Modules\Microsoft.PowerShell.Security\Microsoft.PowerShell.Security.psd1')
$target = $env:SGTCA_WORKER_ACL_TARGET
$acl = Get-Acl -LiteralPath $target
$raw = New-Object System.Security.AccessControl.RawSecurityDescriptor($acl.GetSecurityDescriptorBinaryForm(), 0)
$rules = @($acl.GetAccessRules($true, $true, [System.Security.Principal.SecurityIdentifier]) | ForEach-Object {
    @{ sid = $_.IdentityReference.Value; type = [int]$_.AccessControlType; rights = [int]$_.FileSystemRights;
       inheritance = [int]$_.InheritanceFlags; propagation = [int]$_.PropagationFlags; inherited = [bool]$_.IsInherited }
})
@{ currentSid = [System.Security.Principal.WindowsIdentity]::GetCurrent().User.Value;
   ownerSid = $acl.GetOwner([System.Security.Principal.SecurityIdentifier]).Value;
   canonical = [bool]$acl.AreAccessRulesCanonical; daclPresent = ($null -ne $raw.DiscretionaryAcl);
   rules = $rules } | ConvertTo-Json -Depth 5 -Compress
`;

function probeWindowsAcl(root) {
    const systemRoot = process.env.SystemRoot;
    if (typeof systemRoot !== 'string' || !path.win32.isAbsolute(systemRoot)) {
        return Promise.reject(new Error('document_worker_temp_acl_invalid'));
    }
    const executable = path.win32.join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    return new Promise((resolve, reject) => {
        execFile(executable, ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', SCRIPT], {
            windowsHide: true, shell: false, timeout: 5000, maxBuffer: 64 * 1024,
            encoding: 'utf8', env: { SystemRoot: systemRoot, WINDIR: systemRoot,
                TEMP: process.env.TEMP, TMP: process.env.TMP, SGTCA_WORKER_ACL_TARGET: root }
        }, (error, stdout, stderr) => {
            if (error || stderr.trim()) reject(new Error('document_worker_temp_acl_invalid'));
            else resolve(stdout);
        });
    });
}

// Read-only inspection: inherited entries are accepted only for the same narrow
// trustee set. This snapshot cannot prevent a later ACL change by the owner/admin.
async function validateWorkerTempAcl(root, { platform = process.platform, probe = probeWindowsAcl } = {}) {
    if (platform !== 'win32') return;
    try {
        const output = await probe(root);
        if (typeof output !== 'string' || Buffer.byteLength(output) > 64 * 1024) throw Error();
        const acl = JSON.parse(output.replace(/^\uFEFF/, ''));
        if (!acl || typeof acl !== 'object' || !SID.test(acl.currentSid) || acl.ownerSid !== acl.currentSid
            || acl.canonical !== true || acl.daclPresent !== true || !Array.isArray(acl.rules)
            || acl.rules.length < 1 || acl.rules.length > 512) throw Error();
        const trusted = new Set([acl.currentSid, 'S-1-5-18', 'S-1-5-32-544']);
        let currentFullControl = false;
        for (const rule of acl.rules) {
            if (!rule || typeof rule !== 'object' || !SID.test(rule.sid)
                || ![0, 1].includes(rule.type) || !Number.isInteger(rule.rights) || rule.rights < 1
                || (rule.rights & ~FULL_CONTROL) !== 0
                || ![0, 1, 2, 3].includes(rule.inheritance) || ![0, 1, 2, 3].includes(rule.propagation)
                || typeof rule.inherited !== 'boolean') throw Error();
            if (rule.type === 0 && !trusted.has(rule.sid)) throw Error();
            // Unknown group memberships make any deny ACE ambiguous here.
            if (rule.type === 1) throw Error();
            if (rule.type === 0 && rule.sid === acl.currentSid && rule.rights === FULL_CONTROL
                && rule.inheritance === 3 && rule.propagation === 0) currentFullControl = true;
        }
        if (!currentFullControl) throw Error();
    } catch { throw new Error('document_worker_temp_acl_invalid'); }
}

module.exports = { validateWorkerTempAcl };
