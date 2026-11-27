'use strict';

require('dotenv').config();

const { createApp } = require('./src/app');
const { loadConfig } = require('./src/config');
const { createSupabaseAdmin } = require('./src/infra/supabase');
const { createRestrictedStorage } = require('./src/infra/restricted-storage');
const { closePostgresPool, createPostgresPool } = require('./src/infra/postgres');
const { createPostgresGateway } = require('./src/infra/postgres-gateway');
const { createPermissionsService } = require('./src/services/permissions-service');
const { createCampaignsService } = require('./src/services/campaigns-service');
const { createArchiveService } = require('./src/services/archive-service');
const { createArchiveFileService } = require('./src/services/archive-file-service');
const { createArchiveConsentService } = require('./src/services/archive-consent-service');
const { createBoardService } = require('./src/services/board-service');
const { createReportsService } = require('./src/services/reports-service');
const { createDeadlinesService } = require('./src/services/deadlines-service');
const { createAuditService } = require('./src/services/audit-service');
const { createPickerSearchService } = require('./src/services/picker-search-service'); // F2-A
const { createPaletteSearchService } = require('./src/services/palette-search-service'); // F4-A
const { createCampaignWizardService } = require('./src/services/campaign-wizard-service'); // F2-B
const { createProjectListService } = require('./src/services/project-list-service'); // F2-E
const { createPrivacyService } = require('./src/services/privacy-service');
const { createPanelService } = require('./src/services/panel-service');
const { createSgtcaService } = require('./src/services/sgtca-service');
const { createTurmasService } = require('./src/services/turmas-service');
const { createAccountsService } = require('./src/services/accounts-service');
const { createAuthAdmin } = require('./src/infra/auth-admin');
const { createAdvisorPhotosService } = require('./src/services/advisor-photos-service');

function start(env = process.env) {
    const config = loadConfig(env);
    const supabaseAdmin = createSupabaseAdmin(config);
    const postgresPool = config.postgres
        ? createPostgresPool({ config: config.postgres, max: config.postgresPoolMax })
        : null;
    const postgresGateway = postgresPool ? createPostgresGateway({ pool: postgresPool }) : null;
    const documentBucket = config.documentBucket || 'documentos-tca';
    const service = createSgtcaService({
        // Somente validação de token: o objeto auth administrativo inteiro (admin.*) não chega ao serviço.
        auth: { getUser: (token) => supabaseAdmin.auth.getUser(token) },
        // Somente .from(documentBucket) com download/upload: o restante do Storage administrativo não chega aos serviços.
        storage: createRestrictedStorage({ storage: supabaseAdmin.storage, documentBucket }),
        documentBucket,
        postgresGateway,
        docxEnabled: config.docxPreparationEnabled === true,
    });
    const permissionsService = postgresPool
        ? createPermissionsService({ gateway: postgresGateway })
        : null;
    const campaignsService = postgresPool
        ? createCampaignsService({ gateway: postgresGateway, enrollGate: config.enrollQueue })
        : null;
    const archiveService = postgresPool
        ? createArchiveService({ gateway: postgresGateway })
        : null;
    // J04/A1: bucket privado separado para o acervo; só download/upload nele.
    const archiveBucket = config.archiveBucket || 'acervo-tca';
    const archiveFileService = postgresPool
        ? createArchiveFileService({ gateway: postgresGateway, bucket: archiveBucket,
            storage: createRestrictedStorage({ storage: supabaseAdmin.storage, documentBucket: archiveBucket }),
            // 062: cópia da versão final — somente leitura no bucket documental.
            sourceBucket: documentBucket,
            sourceStorage: createRestrictedStorage({ storage: supabaseAdmin.storage, documentBucket, methods: ['download'] }) })
        : null;
    const boardService = createBoardService({ gateway: postgresGateway });
    const reportsService = createReportsService({ gateway: postgresGateway });
    const deadlinesService = createDeadlinesService({ gateway: postgresGateway });
    const auditService = createAuditService({ gateway: postgresGateway });
    const privacyService = createPrivacyService({ gateway: postgresGateway });
    const archiveConsentService = postgresPool ? createArchiveConsentService({ gateway: postgresGateway }) : null;
    // 066: só criar/alterar/bloquear/excluir usuário e conferir senha — o restante do admin do Auth não sai daqui.
    const authAdmin = createAuthAdmin({ admin: supabaseAdmin.auth.admin, internalUrl: config.supabaseInternalUrl, anonKey: config.supabaseAnonKey });
    const turmasService = postgresPool ? createTurmasService({ gateway: postgresGateway }) : null;
    const accountsService = postgresPool ? createAccountsService({ gateway: postgresGateway, authAdmin }) : null;
    const panelService = postgresPool ? createPanelService({ gateway: postgresGateway, authAdmin }) : null;
    // F1-B (074): orientadores; sem PostgreSQL a rota responde 503.
    const advisorPhotosService = postgresPool ? createAdvisorPhotosService({ gateway: postgresGateway }) : null;
    // F2-A (082): buscas do seletor; sem PostgreSQL a rota responde 503.
    const pickerSearchService = postgresPool ? createPickerSearchService({ gateway: postgresGateway, campaignsService }) : null;
    const paletteSearchService = postgresPool ? createPaletteSearchService({ gateway: postgresGateway }) : null; // F4-A
    const campaignWizardService = postgresPool ? createCampaignWizardService({ gateway: postgresGateway }) : null; // F2-B
    const projectListService = postgresPool ? createProjectListService({ gateway: postgresGateway }) : null; // F2-E
    const app = createApp({ config, service, permissionsService, campaignsService, archiveService, archiveFileService, archiveConsentService, boardService, reportsService, accountsService, turmasService, deadlinesService, auditService, privacyService, panelService, advisorPhotosService, pickerSearchService, paletteSearchService, projectListService, campaignWizardService });

    const server = app.listen(config.port, config.host, () => {
        console.log(JSON.stringify({
            level: 'info',
            event: 'server_started',
            host: config.host,
            port: config.port,
            environment: config.nodeEnv,
        }));
    });

    server.once('close', () => {
        void closePostgresPool(postgresPool);
    });

    return server;
}

if (require.main === module) {
    try {
        start();
    } catch (error) {
        console.error(JSON.stringify({
            level: 'fatal',
            event: 'server_start_failed',
            message: error.message,
        }));
        process.exitCode = 1;
    }
}

module.exports = { start };
