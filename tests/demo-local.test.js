'use strict';

const assert = require('node:assert/strict');
const { after, before, test } = require('node:test');
const { createDemoApp, PASSWORD } = require('./helpers/site-preview.cjs');
const { campaignDemoIds } = require('./helpers/campaigns-preview.cjs');

let server;
let base;
let origin;
let campaignAttemptKey;
let campaignProjectId;

before(async () => {
    const demo = createDemoApp({ port: 0 });
    origin = demo.origin;
    server = demo.app.listen(0, '127.0.0.1');
    await new Promise((resolve, reject) => server.once('listening', resolve).once('error', reject));
    base = `http://127.0.0.1:${server.address().port}`;
    // A origem validada é a origem configurada da demonstração; em porta efêmera,
    // os testes enviam esse valor explicitamente sem expor o servidor na rede.
});

after(() => new Promise(resolve => server.close(resolve)));

async function login(email = 'aluno@example.test', password = PASSWORD) {
    return fetch(`${base}/api/demo-auth/login`, {
        method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, password }),
    });
}

async function authorized(path, token, options = {}) {
    return fetch(`${base}${path}`, { ...options, headers: { Authorization: `Bearer ${token}`, ...options.headers } });
}

test('F04 demo concedeu gestão global somente à fixture exclusiva e consulta usa DTO mínimo', async () => {
    const manager = (await (await login('acessos@example.test')).json()).data.session.access_token;
    const coordinator = (await (await login('coordenacao@example.test')).json()).data.session.access_token;
    assert.equal((await authorized('/api/access-admin/model', manager)).status, 200);
    assert.equal((await authorized('/api/access-admin/model', coordinator)).status, 403);
    const nav = (await (await authorized('/api/navigation', manager)).json()).data;
    assert.ok(nav.itens.some(item => item.href === '/access-admin'));
    const response = await authorized('/api/access-admin/people?search=Gestora&limit=1', manager);
    assert.equal(response.status, 200);
    const person = (await response.json()).data.pessoas[0];
    assert.deepEqual(Object.keys(person).sort(), ['ativo','id','nome']);
    const detail = await authorized(`/api/access-admin/people/${person.id}/access?limit=1`, manager);
    assert.equal(detail.status,200); assert.doesNotMatch(JSON.stringify(await detail.json()), /motivo|email|cpf|tema_proposto/);
    assert.equal((await fetch(`${base}/access-admin`)).status,200);
});

test('demo contextual pagina próprios projetos e rejeita query alheia ou inválida', async () => {
    const token=(await (await login()).json()).data.session.access_token;
    const listed=await authorized('/api/aluno/projetos?limit=1',token);
    assert.equal(listed.status,200);
    const project=(await listed.json()).data.projetos[0].id_projeto;
    assert.equal((await authorized('/api/aluno/dashboard?project='+project,token)).status,200);
    assert.equal((await authorized('/api/aluno/dashboard?project=123e4567-e89b-42d3-a456-426614174007',token)).status,403);
    assert.equal((await authorized('/api/aluno/dashboard?project=invalid',token)).status,400);
    assert.equal((await authorized('/api/aluno/dashboard?project='+project+'&project='+project,token)).status,400);
    assert.equal((await authorized('/api/aluno/projetos?limit=51',token)).status,400);
    const result=await authorized('/api/aluno/projeto/tema?project='+project,token,{method:'PATCH',headers:{'Content-Type':'application/json'},body:JSON.stringify({tema_proposto:'Tema contextual com dados sintéticos',id_aluno:'123e4567-e89b-42d3-a456-426614174005'})});
    assert.equal(result.status,200);
    assert.deepEqual(Object.keys((await result.json()).data.projeto).sort(),['id','status','tema_proposto']);
});

test('login recusa origem diferente e credenciais erradas', async () => {
    const foreign = await fetch(`${base}/api/demo-auth/login`, { method: 'POST', headers: { Origin: 'http://evil.example', 'Content-Type': 'application/json' }, body: '{}' });
    assert.equal(foreign.status, 403);
    const wrong = await login('aluno@example.test', 'senha-incorreta');
    assert.equal(wrong.status, 401);
});

test('token aleatório autentica, token forjado falha e logout revoga', async () => {
    const response = await login();
    assert.equal(response.status, 200);
    const token = (await response.json()).data.session.access_token;
    assert.ok(token.length >= 40);
    assert.equal((await authorized('/api/me', 'synthetic-student')).status, 401);
    assert.equal((await authorized('/api/me', token)).status, 200);
    const logout = await authorized('/api/demo-auth/logout', token, { method: 'POST', headers: { Origin: origin } });
    assert.equal(logout.status, 200);
    assert.equal((await authorized('/api/me', token)).status, 401);
});

test('fluxos de aluno persistem tema, mensagens e notificações em memória', async () => {
    const token = (await (await login()).json()).data.session.access_token;
    let dashboard = await (await authorized('/api/aluno/dashboard', token)).json();
    assert.match(dashboard.data.projeto.tema_proposto, /sintéticos/i);
    const theme = 'Tema alterado na demonstração';
    const changed = await authorized('/api/aluno/projeto/tema', token, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ tema_proposto: theme }) });
    assert.equal(changed.status, 200);
    dashboard = await (await authorized('/api/aluno/dashboard', token)).json();
    assert.equal(dashboard.data.projeto.tema_proposto, theme);

    const sent = await authorized('/api/aluno/projeto/mensagens', token, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ client_request_id: crypto.randomUUID(), conteudo: 'Mensagem de teste da prévia.' }) });
    assert.equal(sent.status, 201);
    const messages = await (await authorized('/api/aluno/projeto/mensagens', token)).json();
    assert.ok(messages.data.mensagens.some(item => item.conteudo === 'Mensagem de teste da prévia.'));

    const notifications = await (await authorized('/api/notifications', token)).json();
    const notification = notifications.data.notificacoes[0];
    assert.equal(notifications.data.naoLidas, 1);
    assert.equal((await authorized(`/api/notifications/${notification.id}/read`, token, { method: 'PATCH' })).status, 200);
    assert.equal((await (await authorized('/api/notifications', token)).json()).data.naoLidas, 0);
});

test('professor acessa projeto e documentos são recusados sem falso sucesso', async () => {
    const token = (await (await login('orientadora@example.test')).json()).data.session.access_token;
    const dashboard = await authorized('/api/professor/dashboard', token);
    assert.equal(dashboard.status, 200);
    assert.equal((await dashboard.json()).data.projetos.length, 1);
    const reply = await authorized('/api/professor/projetos/123e4567-e89b-42d3-a456-426614174002/mensagens', token, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ client_request_id: crypto.randomUUID(), conteudo: 'Resposta da orientadora na prévia.' }) });
    assert.equal(reply.status, 201);
    const reloaded = await (await authorized('/api/professor/projetos/123e4567-e89b-42d3-a456-426614174002/mensagens', token)).json();
    assert.ok(reloaded.data.mensagens.some(item => item.conteudo === 'Resposta da orientadora na prévia.'));
    const download = await authorized('/api/professor/projetos/123e4567-e89b-42d3-a456-426614174002/versoes/123e4567-e89b-42d3-a456-426614174003/arquivo', token);
    assert.equal(download.status, 503);
    assert.equal((await download.json()).code, 'DEMO_DOCUMENTS_UNAVAILABLE');
});

test('coordenação demo prepara banca fictícia sem liberar arquivo inexistente', async () => {
    const coordinator = (await (await login('coordenacao@example.test')).json()).data.session.access_token;
    const student = (await (await login()).json()).data.session.access_token;
    assert.equal((await fetch(`${base}/board-admin`)).status, 200);
    assert.equal((await authorized('/api/board/projects', student)).status, 403);
    const projectsResponse = await authorized('/api/board/projects', coordinator);
    assert.equal(projectsResponse.status, 200);
    const projects = (await projectsResponse.json()).data.projetos;
    assert.equal(projects.length, 1);
    assert.equal(projects[0].id_banca, null);
    const projectId = projects[0].id_projeto;
    const candidatesResponse = await authorized(`/api/board/projects/${projectId}/candidates`, coordinator);
    assert.equal(candidatesResponse.status, 200);
    const candidates = (await candidatesResponse.json()).data.candidatos;
    assert.equal(candidates.length, 2);
    const preparedResponse = await authorized(`/api/board/projects/${projectId}/prepare`, coordinator, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id_especialista: candidates[0].id_usuario, id_terceiro: candidates[1].id_usuario }),
    });
    assert.equal(preparedResponse.status, 201);
    const prepared = (await preparedResponse.json()).data;
    assert.equal(prepared.estado, 'preparada');
    const professor = (await (await login('orientadora@example.test')).json()).data.session.access_token;
    const assigned = await authorized('/api/board/mine', professor);
    assert.equal(assigned.status, 200);
    assert.deepEqual((await assigned.json()).data.bancas, [{ id_banca: prepared.id,
        posicao: 'orientador', estado_acesso: 'aguardando_envio', tema: null, id_versao: null }]);
    const emptyRubric = await authorized(`/api/board/${prepared.id}/rubric`, coordinator);
    assert.equal(emptyRubric.status, 200);
    assert.equal((await emptyRubric.json()).data.estado, 'ausente');
    const draftRubric = await authorized(`/api/board/${prepared.id}/rubric`, coordinator, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ versao_esperada: 0, motivo: 'Rubrica fictícia da demonstração',
            criterios: [{ nome: 'Clareza', descricao: null, ordem: 1, peso: 2 }] }),
    });
    assert.equal(draftRubric.status, 200);
    assert.equal((await draftRubric.json()).data.estado, 'rascunho');
    const publishRubric = await authorized(`/api/board/${prepared.id}/rubric/publish`, coordinator, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ versao_esperada: 1, motivo: 'Publicação fictícia da rubrica' }),
    });
    assert.equal(publishRubric.status, 409);
    const releaseResponse = await authorized(`/api/board/${prepared.id}/releases`, coordinator, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ leitura_liberada: true, avaliacao_liberada: false,
            avaliacao_inicio: null, avaliacao_fim: null, motivo: 'Liberação sintética de leitura' }),
    });
    assert.equal(releaseResponse.status, 409);
    assert.equal((await releaseResponse.json()).code, 'BOARD_NOT_SENT');
});

test('páginas exibem faixa de demonstração e shim local', async () => {
    const pageResponse = await fetch(`${base}/project`);
    assert.equal(pageResponse.status, 200);
    const csp = pageResponse.headers.get('content-security-policy');
    assert.match(csp, /script-src 'self'/);
    assert.doesNotMatch(csp, /script-src[^;]*'unsafe-inline'/);
    assert.match(csp, /style-src 'self' 'unsafe-inline'/);
    assert.match(csp, /form-action 'self'/);
    assert.doesNotMatch(csp, /upgrade-insecure-requests/);
    const page = await pageResponse.text();
    assert.match(page, /DEMONSTRAÇÃO LOCAL/);
    const shimResponse = await fetch(`${base}/vendor/supabase.js`);
    assert.equal(shimResponse.status, 200);
    assert.match(shimResponse.headers.get('content-security-policy'), /script-src 'self'/);
    const shim = await shimResponse.text();
    assert.match(shim, /signInWithPassword/);
    assert.match(shim, /demo-auth\/login/);
    for (const asset of ['/assets/login-guard.js', '/assets/login.js']) {
        const response = await fetch(`${base}${asset}`);
        assert.equal(response.status, 200, asset);
        assert.match(response.headers.get('content-type'), /javascript/, asset);
    }
});

test('acervo sintético pesquisa título e tema sem disponibilizar arquivos', async () => {
    const token = (await (await login()).json()).data.session.access_token;
    const page = await fetch(`${base}/archive`);
    assert.equal(page.status, 200);
    assert.match(await page.text(), /<title>Acervo · METIS<\/title>/);
    const all = await authorized('/api/archive', token);
    assert.equal(all.status, 200);
    const catalog = (await all.json()).data;
    assert.equal(catalog.total, 2);
    assert.equal(catalog.items.some(item => Object.hasOwn(item, 'storageKey')), false);
    const byTitle = (await (await authorized('/api/archive?q=chuva', token)).json()).data;
    assert.equal(byTitle.total, 1);
    const byTheme = (await (await authorized('/api/archive?q=identidade', token)).json()).data;
    assert.equal(byTheme.total, 1);
    const detail = (await (await authorized(`/api/archive/${byTitle.items[0].id}`, token)).json()).data;
    assert.equal(detail.title, byTitle.items[0].title);
    assert.equal((await authorized('/api/archive', 'forged')).status, 401);
});

test('coordenação cataloga rascunho histórico privado sem publicá-lo', async () => {
    const studentToken = (await (await login()).json()).data.session.access_token;
    const managerToken = (await (await login('coordenacao@example.test')).json()).data.session.access_token;
    assert.equal((await authorized('/api/archive/administration', studentToken)).status, 403);
    const studentNavigation = (await (await authorized('/api/navigation', studentToken)).json()).data.itens;
    const managerNavigation = (await (await authorized('/api/navigation', managerToken)).json()).data.itens;
    assert.equal(studentNavigation.some(item => item.href === '/archive-admin'), false);
    assert.equal(managerNavigation.some(item => item.href === '/archive-admin'), true);
    const page = await fetch(`${base}/archive-admin`);
    assert.equal(page.status, 200);
    assert.match(await page.text(), /id="acervo-aba-catalogar"[\s\S]*Novo trabalho histórico/); // F3-E: a catalogação é a aba Catalogar do Acervo
    const record = { sourceReference: 'demo-2024-01', title: 'Um TCA ainda privado', theme: 'Memória escolar', abstract: 'Resumo sintético de pesquisa histórica.', keywords: ['história'], year: 2024, area: 'Humanas', authors: ['Autora fictícia'], advisor: 'Orientador fictício' };
    const created = await authorized('/api/archive/administration', managerToken, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(record) });
    assert.equal(created.status, 200);
    const item = (await created.json()).data;
    assert.equal(item.state, 'rascunho');
    assert.equal(item.sourceReference, record.sourceReference);
    assert.equal((await (await authorized('/api/archive?q=Memória', studentToken)).json()).data.items.some(entry => entry.id === item.id), false);
    const listed = await authorized('/api/archive/administration', managerToken);
    assert.equal(listed.status, 200);
    assert.equal((await listed.json()).data.items.some(entry => entry.id === item.id), true);
    const duplicate = await authorized('/api/archive/administration', managerToken, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(record) });
    assert.equal(duplicate.status, 409);
    const changed = await authorized(`/api/archive/administration/${item.id}`, managerToken, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...record, title: 'Título corrigido' }) });
    assert.equal(changed.status, 200);
    assert.equal((await changed.json()).data.title, 'Título corrigido');
});

test('importação em lote cria apenas rascunhos e duplicata aborta o lote inteiro', async () => {
    const managerToken = (await (await login('coordenacao@example.test')).json()).data.session.access_token;
    const studentToken = (await (await login()).json()).data.session.access_token;
    const item = suffix => ({ sourceReference: `lote-demo-${suffix}`, title: `Trabalho histórico ${suffix}`, theme: 'Tema histórico da escola', year: 2021 });
    const post = items => authorized('/api/archive/administration/batch', managerToken, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ items }),
    });
    const first = await post([item('a'), item('b')]);
    assert.equal(first.status, 200);
    assert.equal((await first.json()).data.count, 2);
    const failed = await post([item('c'), item('a')]);
    assert.equal(failed.status, 409);
    const management = (await (await authorized('/api/archive/administration', managerToken)).json()).data.items;
    assert.equal(management.some(entry => entry.sourceReference === 'lote-demo-c'), false);
    assert.equal(management.some(entry => entry.sourceReference === 'lote-demo-b'), true);
    const publicItems = (await (await authorized('/api/archive?q=Trabalho%20hist%C3%B3rico', studentToken)).json()).data.items;
    assert.equal(publicItems.some(entry => entry.title?.startsWith('Trabalho histórico')), false);
    const denied = await authorized('/api/archive/administration/batch', studentToken, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ items: [item('d')] }),
    });
    assert.equal(denied.status, 403);
});

test('inventário privado filtra título, tema, referência, ano e área sem alterar busca pública', async () => {
    const managerToken = (await (await login('coordenacao@example.test')).json()).data.session.access_token;
    const studentToken = (await (await login()).json()).data.session.access_token;
    const input = [
        { sourceReference: 'filtro-horta-2020', title: 'Horta escolar', theme: 'Alimentação sustentável', year: 2020, area: 'Ciências da Natureza' },
        { sourceReference: 'filtro-historia-2021', title: 'Memória do bairro', theme: 'História oral', year: 2021, area: 'Ciências Humanas' },
    ];
    const added = await authorized('/api/archive/administration/batch', managerToken, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ items: input }),
    });
    assert.equal(added.status, 200);
    for (const query of ['q=Horta', 'q=sustent%C3%A1vel', 'q=filtro-horta-2020', 'year=2020', 'area=Natureza']) {
        const response = await authorized(`/api/archive/administration?${query}`, managerToken);
        assert.equal(response.status, 200, query);
        const data = (await response.json()).data;
        assert.equal(data.total, 1, query);
        assert.equal(data.items[0].sourceReference, 'filtro-horta-2020', query);
    }
    const noMatch = (await (await authorized('/api/archive/administration?q=Horta&year=2021', managerToken)).json()).data;
    assert.equal(noMatch.total, 0);
    assert.equal((await authorized('/api/archive/administration?q=Horta', studentToken)).status, 403);
    const publicResults = (await (await authorized('/api/archive?q=Horta', studentToken)).json()).data;
    assert.equal(publicResults.total, 0);
});

test('demonstração aceita lote de metadados válido acima de 8 KiB', async () => {
    const managerToken = (await (await login('coordenacao@example.test')).json()).data.session.access_token;
    const items = [1, 2].map(index => ({
        sourceReference: `lote-extenso-${index}`, title: `Trabalho extenso ${index}`,
        theme: 'Tema histórico', year: 2022, abstract: 'Resumo sintético '.repeat(260),
    }));
    const body = JSON.stringify({ items });
    assert.ok(Buffer.byteLength(body) > 8 * 1024);
    assert.ok(Buffer.byteLength(body) < 30 * 1024);
    const response = await authorized('/api/archive/administration/batch', managerToken, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body,
    });
    assert.equal(response.status, 200);
    assert.equal((await response.json()).data.count, 2);
});

test('campanhas da demonstração listam, detalham e preservam idempotência por ator', async () => {
    const session = (await (await login('campanha@example.test')).json()).data.session;
    const token = session.access_token;
    const list = await authorized('/api/campaigns', token);
    assert.equal(list.status, 200);
    assert.equal((await list.json()).data.campanhas[0].id, campaignDemoIds.campaign);
    const detail = await authorized(`/api/campaigns/${campaignDemoIds.campaign}`, token);
    assert.equal(detail.status, 200);
    assert.equal((await detail.json()).data.ofertas.length, 2);

    const clientRequestId = crypto.randomUUID();
    campaignAttemptKey = clientRequestId;
    const body = JSON.stringify({ offerId: campaignDemoIds.offer, clientRequestId });
    const first = await authorized(`/api/campaigns/${campaignDemoIds.campaign}/enroll`, token, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body });
    assert.equal(first.status, 201);
    const confirmation = (await first.json()).data;
    assert.equal(confirmation.replay, false);
    assert.ok(confirmation.id_projeto);
    campaignProjectId = confirmation.id_projeto;
    const replay = await authorized(`/api/campaigns/${campaignDemoIds.campaign}/enroll`, token, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body });
    assert.equal(replay.status, 201);
    const repeated = (await replay.json()).data;
    assert.equal(repeated.replay, true);
    assert.equal(repeated.id_projeto, campaignProjectId);
    const confirmed = (await (await authorized(`/api/campaigns/${campaignDemoIds.campaign}`, token)).json()).data.inscricao;
    assert.equal(confirmed.id_projeto, campaignProjectId);
});

test('campanha não compartilha chave entre atores e recusa oferta sem vagas', async () => {
    const otherToken = (await (await login('outro@example.test')).json()).data.session.access_token;
    const otherActor = await authorized(`/api/campaigns/${campaignDemoIds.campaign}/enroll`, otherToken, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ offerId: campaignDemoIds.offer, clientRequestId: campaignAttemptKey }) });
    assert.equal(otherActor.status, 409);
    assert.equal((await otherActor.json()).code, 'SGTCA_VAGAS_ESGOTADAS');

    const full = await authorized(`/api/campaigns/${campaignDemoIds.campaign}/enroll`, otherToken, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ offerId: campaignDemoIds.fullOffer, clientRequestId: crypto.randomUUID() }) });
    assert.equal(full.status, 409);
    assert.equal((await full.json()).code, 'SGTCA_VAGAS_ESGOTADAS');
});

test('navegação calculada no servidor oferece campanhas apenas ao aluno elegível da demonstração', async () => {
    const eligible = (await (await login('campanha@example.test')).json()).data.session.access_token;
    const navigation = await (await authorized('/api/navigation', eligible)).json();
    assert.ok(navigation.data.itens.some(item => item.href === '/campaigns'));
    const regular = (await (await login()).json()).data.session.access_token;
    const regularNavigation = await (await authorized('/api/navigation', regular)).json();
    assert.equal(regularNavigation.data.itens.some(item => item.href === '/campaigns'), false);
});

test('coordenação demo administra estado em memória e aluno não acessa visão administrativa', async () => {
    const studentToken = (await (await login('campanha@example.test')).json()).data.session.access_token;
    assert.equal((await authorized(`/api/campaigns/${campaignDemoIds.campaign}/administration`, studentToken)).status, 403);

    const deniedCancel = await authorized(`/api/campaigns/${campaignDemoIds.campaign}/cancel`, studentToken, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ enrollmentId: crypto.randomUUID(), reason: 'Aluno não pode intervir na inscrição.' }),
    });
    assert.equal(deniedCancel.status, 403);

    const coordinatorToken = (await (await login('coordenacao@example.test')).json()).data.session.access_token;
    const navigation = await (await authorized('/api/navigation', coordinatorToken)).json();
    assert.ok(navigation.data.itens.some(item => item.href === '/campaign-admin'));
    const administration = await authorized(`/api/campaigns/${campaignDemoIds.campaign}/administration`, coordinatorToken);
    assert.equal(administration.status, 200);
    const enrollment = (await administration.json()).data.inscricoes[0];
    assert.ok(enrollment?.id);
    assert.equal((await authorized(`/api/campaigns/catalog/${campaignDemoIds.cycle}`, coordinatorToken)).status, 200);

    const offer = await authorized(`/api/campaigns/${campaignDemoIds.campaign}/offers`, coordinatorToken, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({
            stageId: '123e4567-e89b-42d3-a456-426614174012', professorId: '123e4567-e89b-42d3-a456-426614174006',
            professorDisplayName: 'Professor adicional', capacity: 2, interestArea: 'Pesquisa aplicada', reason: 'Oferta sintética para demonstração.',
        }),
    });
    assert.equal(offer.status, 201);
    const newOfferId = (await offer.json()).data;
    const unchanged = await authorized(`/api/campaigns/${campaignDemoIds.campaign}/reassign`, coordinatorToken, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ enrollmentId: enrollment.id, newOfferId: enrollment.id_oferta, reason: 'Tentativa sintética sem troca de oferta.' }),
    });
    assert.equal(unchanged.status, 409);
    assert.equal((await unchanged.json()).code, 'SGTCA_WORKSPACE_INDISPONIVEL');
    const reassigned = await authorized(`/api/campaigns/${campaignDemoIds.campaign}/reassign`, coordinatorToken, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ enrollmentId: enrollment.id, newOfferId, reason: 'Reatribuição sintética da demonstração.' }),
    });
    assert.equal(reassigned.status, 409);
    assert.equal((await reassigned.json()).code, 'SGTCA_WORKSPACE_INDISPONIVEL');
    let afterMutation = (await (await authorized(`/api/campaigns/${campaignDemoIds.campaign}/administration`, coordinatorToken)).json()).data;
    assert.equal(afterMutation.ofertas.find(item => item.id === enrollment.id_oferta).ocupadas, 1);
    assert.equal(afterMutation.ofertas.find(item => item.id === newOfferId).ocupadas, 0);
    const cancelled = await authorized(`/api/campaigns/${campaignDemoIds.campaign}/cancel`, coordinatorToken, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ enrollmentId: enrollment.id, reason: 'Cancelamento sintético da demonstração.' }),
    });
    assert.equal(cancelled.status, 409);
    assert.equal((await cancelled.json()).code, 'SGTCA_WORKSPACE_INDISPONIVEL');
    const cancelledAgain = await authorized(`/api/campaigns/${campaignDemoIds.campaign}/cancel`, coordinatorToken, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ enrollmentId: enrollment.id, reason: 'Segundo cancelamento sintético deve ser recusado.' }),
    });
    assert.equal(cancelledAgain.status, 409);
    assert.equal((await cancelledAgain.json()).code, 'SGTCA_WORKSPACE_INDISPONIVEL');
    const revive = await authorized(`/api/campaigns/${campaignDemoIds.campaign}/reassign`, coordinatorToken, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ enrollmentId: enrollment.id, newOfferId: enrollment.id_oferta, reason: 'Inscrição cancelada não pode ser reativada.' }),
    });
    assert.equal(revive.status, 409);
    assert.equal((await revive.json()).code, 'SGTCA_WORKSPACE_INDISPONIVEL');
    const wrongCampaign = '123e4567-e89b-42d3-a456-426614174099';
    const mismatch = await authorized(`/api/campaigns/${wrongCampaign}/cancel`, coordinatorToken, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ enrollmentId: enrollment.id, reason: 'Campanha divergente deve ser recusada.' }),
    });
    assert.equal(mismatch.status, 404);
    const studentDetail = await (await authorized(`/api/campaigns/${campaignDemoIds.campaign}`, studentToken)).json();
    assert.equal(studentDetail.data.inscricao.estado, 'confirmada');
    const replayAfterCancellation = await authorized(`/api/campaigns/${campaignDemoIds.campaign}/enroll`, studentToken, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ offerId: campaignDemoIds.offer, clientRequestId: campaignAttemptKey }),
    });
    assert.equal(replayAfterCancellation.status, 201);
    assert.equal((await replayAfterCancellation.json()).data.id_projeto, campaignProjectId);

    const configured = await authorized(`/api/campaigns/${campaignDemoIds.campaign}/configure`, coordinatorToken, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({
            state: 'encerrada', opensAt: '2026-01-01T00:00:00Z', closesAt: '2026-12-31T23:59:59Z', reason: 'Encerramento sintético da demonstração.',
        }),
    });
    assert.equal(configured.status, 200);
    const reloaded = await (await authorized(`/api/campaigns/${campaignDemoIds.campaign}/administration`, coordinatorToken)).json();
    assert.equal(reloaded.data.estado, 'encerrada');
    assert.equal(reloaded.data.inscricoes[0].estado, 'confirmada');
    assert.equal(reloaded.data.ofertas.find(item => item.id === newOfferId).ocupadas, 0);
});

test('aluno de campanha abre o projeto confirmado, salva tema e reencontra após recarregar', async () => {
    const token = (await (await login('campanha@example.test')).json()).data.session.access_token;
    const dashboard = await authorized('/api/aluno/dashboard?project=' + campaignProjectId, token);
    assert.equal(dashboard.status, 200);
    const project = (await dashboard.json()).data.projeto;
    assert.equal(project.id, campaignProjectId);
    assert.equal(project.tema_proposto, null);
    assert.equal(project.status, 'inscrito');
    const theme = 'Tema escolhido depois da confirmação da oferta';
    const saved = await authorized('/api/aluno/projeto/tema?project=' + campaignProjectId, token, {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ tema_proposto: theme }),
    });
    assert.equal(saved.status, 200);
    const reloaded = (await (await authorized('/api/aluno/dashboard?project=' + campaignProjectId, token)).json()).data.projeto;
    assert.equal(reloaded.id, campaignProjectId);
    assert.equal(reloaded.tema_proposto, theme);
    const thirdParty = (await (await login('outro@example.test')).json()).data.session.access_token;
    assert.equal((await authorized('/api/aluno/dashboard?project=' + campaignProjectId, thirdParty)).status, 403);
});
