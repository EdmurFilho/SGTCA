'use strict';

// Manual, synthetic-only integration check. No dotenv, worker credentials or remote services.
// Run: node scripts/test-document-container-local.cjs
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { promisify } = require('node:util');
const { execFile } = require('node:child_process');
const { createHash } = require('node:crypto');
const { createDocumentInspectionContainer } = require('../src/infra/document-inspection-container');
const { inspectPdfFile } = require('../src/document-inspection');
const exec = promisify(execFile);
const dockerPath = 'C:/Users/marci/AppData/Local/Programs/DockerDesktop/resources/bin/docker.exe';
const host = 'npipe:////./pipe/docker_engine';
const env = Object.fromEntries(['SystemRoot', 'WINDIR'].filter((key) => process.env[key]).map((key) => [key, process.env[key]]));
env.LANG = 'C'; env.LC_ALL = 'C';
const options = { env, shell: false, windowsHide: true, timeout: 30000, maxBuffer: 65536 };
const report = { scope: 'provisional-local-synthetic-behavior-only', checks: {}, limitations: [
    'Does not certify dependency support, host isolation, malware detection, timeout recovery, Linux, Auth, Storage or database permissions.',
    'No malware fixture, signature download, network inspection or production data is used.'
] };

async function docker(args) {
    return (await exec(dockerPath, ['--host', host, ...args], options)).stdout.trim();
}

function minimalPdf(active = false) {
    const objects = [active ? '<< /Type /Catalog /Pages 2 0 R /OpenAction << /S /JavaScript /JS (void 0) >> >>' : '<< /Type /Catalog /Pages 2 0 R >>',
        '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
        '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Resources << >> /Contents 4 0 R >>',
        '<< /Length 0 >>\nstream\nendstream'];
    let pdf = '%PDF-1.4\n';
    const offsets = [0];
    for (const [index, body] of objects.entries()) {
        offsets.push(Buffer.byteLength(pdf));
        pdf += `${index + 1} 0 obj\n${body}\nendobj\n`;
    }
    const xref = Buffer.byteLength(pdf);
    pdf += 'xref\n0 5\n0000000000 65535 f \n';
    pdf += offsets.slice(1).map((offset) => `${String(offset).padStart(10, '0')} 00000 n \n`).join('');
    pdf += `trailer\n<< /Size 5 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
    return Buffer.from(pdf);
}

async function restrictWindowsDirectory(directory) {
    // Protect only the newly created directory; preserve all parent/host policies.
    const literal = directory.replace(/'/g, "''");
    const script = `$ErrorActionPreference='Stop'; $p='${literal}'; `
        + '$sid=[System.Security.Principal.WindowsIdentity]::GetCurrent().User; '
        + '$acl=New-Object System.Security.AccessControl.DirectorySecurity; '
        + '$acl.SetAccessRuleProtection($true,$false); $acl.SetOwner($sid); '
        + "$ids=@($sid.Value,'S-1-5-18','S-1-5-32-544') | Select-Object -Unique; "
        + 'foreach($id in $ids){ $s=New-Object System.Security.Principal.SecurityIdentifier($id); '
        + "$r=New-Object System.Security.AccessControl.FileSystemAccessRule($s,'FullControl','ContainerInherit,ObjectInherit','None','Allow'); $acl.AddAccessRule($r) }; "
        + 'Set-Acl -LiteralPath $p -AclObject $acl; $actual=Get-Acl -LiteralPath $p; '
        + "if(-not $actual.AreAccessRulesProtected){throw 'acl_not_protected'}; "
        + '$rules=$actual.GetAccessRules($true,$true,[System.Security.Principal.SecurityIdentifier]); '
        + "if($rules.Count -ne $ids.Count){throw 'unexpected_acl_count'}; "
        + "foreach($r in $rules){if($r.IsInherited -or $r.AccessControlType -ne 'Allow' -or $r.IdentityReference.Value -notin $ids -or $r.FileSystemRights -ne 'FullControl'){throw 'unexpected_acl_rule'}}; "
        + "Write-Output 'restricted_current_user_system_administrators'";
    const powershell = path.join(process.env.SystemRoot || 'C:/Windows', 'System32/WindowsPowerShell/v1.0/powershell.exe');
    const result = await exec(powershell, ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')], options);
    assert.equal(result.stdout.trim(), 'restricted_current_user_system_administrators');
}

async function main() {
    report.stage = 'resolve_local_image';
    assert.equal(process.platform, 'win32', 'This harness explicitly targets this Windows Docker Desktop installation.');
    await fs.access(dockerPath);
    const imageId = await docker(['image', 'inspect', 'sgtca-inspector:local', '--format', '{{.Id}}']);
    assert.match(imageId, /^sha256:[a-f0-9]{64}$/);
    report.imageId = imageId;
    const before = new Set((await docker(['container', 'ls', '--all', '--filter', 'name=sgtca-inspection-', '--format', '{{.Names}}'])).split('\n').filter(Boolean));
    let root;
    try {
        report.stage = 'restrict_temporary_directory';
        root = await fs.mkdtemp(path.join(os.tmpdir(), 'sgtca-synthetic-inspection-'));
        await restrictWindowsDirectory(root);
        report.checks.temporaryAcl = 'restricted_current_user_system_administrators';
        const valid = path.join(root, 'valid.pdf');
        const invalid = path.join(root, 'invalid.pdf');
        const active = path.join(root, 'active.pdf');
        await fs.writeFile(valid, minimalPdf(), { flag: 'wx' });
        await fs.writeFile(invalid, 'Synthetic invalid PDF: no PDF objects or cross-reference table.\n', { flag: 'wx' });
        // Inert synthetic string only. This file is never rendered or executed.
        await fs.writeFile(active, minimalPdf(true), { flag: 'wx' });
        const runner = createDocumentInspectionContainer({ dockerPath, imageId, tempRoot: root });
        report.stage = 'preflight';
        assert.deepEqual(await runner.runCommand('clamscan', ['--no-summary', '--infected', valid]), { error: 'preflight_required' });
        report.checks.preflight = await runner.preflight();
        report.dependencyStatus = {
            observedClamavVersion: report.checks.preflight.clamavVersion || null,
            reviewedStableCompatibilityFloor: '1.4.x >= 1.4.6 or 1.5.x >= 1.5.4; unknown branches refused',
            acceptedByProductionPreflight: report.checks.preflight.schemaVersion === 1,
            latestReleaseOrFullDependencyAudit: 'not certified by this behavioral harness'
        };
        assert.equal(report.checks.preflight.schemaVersion, 1, JSON.stringify(report.checks.preflight));
        for (const [label, file, expected, reason] of [['validPdf', valid, 'clean', 'inspected'],
            ['invalidPdf', invalid, 'rejected', 'invalid_pdf'], ['activePdf', active, 'rejected', 'active_pdf']]) {
            report.stage = label;
            const expectedSha256 = createHash('sha256').update(await fs.readFile(file)).digest('hex');
            const result = await inspectPdfFile({ filePath: file, expectedSha256,
                pdfCheckerPath: 'qpdf', clamavPath: 'clamscan', runCommand: runner.runCommand });
            report.checks[label] = { outcome: result.outcome, reason: result.reason };
            assert.equal(result.outcome, expected, JSON.stringify(report.checks[label]));
            assert.equal(result.reason, reason);
        }
        report.stage = 'hashMismatch';
        let scannerCalled = false;
        const mismatch = await inspectPdfFile({ filePath: valid, expectedSha256: '0'.repeat(64),
            pdfCheckerPath: 'qpdf', clamavPath: 'clamscan', runCommand: async (...args) => {
                scannerCalled = true; return runner.runCommand(...args);
            } });
        report.checks.hashMismatch = { outcome: mismatch.outcome, reason: mismatch.reason, scannerCalled };
        assert.deepEqual(report.checks.hashMismatch, { outcome: 'rejected', reason: 'hash_mismatch', scannerCalled: false });
    } finally {
        try {
            const after = (await docker(['container', 'ls', '--all', '--filter', 'name=sgtca-inspection-', '--format', '{{.Names}}'])).split('\n').filter(Boolean);
            report.checks.noNewInspectionContainers = after.every((name) => before.has(name));
        } catch {
            report.checks.noNewInspectionContainers = false;
        } finally {
            if (root) {
                await fs.rm(root, { recursive: true, force: true });
                report.checks.temporaryFilesRemoved = true;
            }
        }
        assert.equal(report.checks.noNewInspectionContainers, true, 'Unexpected inspection container remains; investigate manually.');
    }
    report.stage = 'completed';
}

main().then(() => { report.passed = true; console.log(JSON.stringify(report, null, 2)); })
    .catch((error) => {
        report.passed = false;
        report.failure = { code: error.code || 'assertion_or_operation_failed', message: error instanceof assert.AssertionError ? error.message : 'Local verification failed; no approval granted.' };
        console.log(JSON.stringify(report, null, 2)); process.exitCode = 1;
    });
