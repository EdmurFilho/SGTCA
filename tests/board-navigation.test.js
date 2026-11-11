'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createApp } = require('../src/app');
const { HttpError } = require('../src/errors');
const config = { nodeEnv: 'test', serveStatic: true, trustProxy: false, corsOrigins: [], supabaseUrl: 'https://example.test', supabaseAnonKey: 'anon' };
const silent = { log() {}, error() {} };
const userId = '11111111-1111-4111-8111-111111111111';
async function call(boardService) {
  const service = { async authenticate() { return { userId }; }, async getMyNavigation() { return { perfil: { id: userId }, itens: [] }; } };
  const app = createApp({ config, service, boardService, logger: silent });
  const server = await new Promise(resolve => { const value = app.listen(0, '127.0.0.1', () => resolve(value)); });
  try { const base = `http://127.0.0.1:${server.address().port}`; const navigation = await fetch(`${base}/api/navigation`, { headers: { Authorization: 'Bearer synthetic' } }); const page = await fetch(`${base}/board-admin`); const memberPage = await fetch(`${base}/my-boards`); return { navigation: await navigation.json(), pageStatus: page.status, memberPageStatus: memberPage.status }; }
  finally { await new Promise(resolve => server.close(resolve)); }
}
test('link da banca aparece apenas para projeto autorizado e página está na lista explícita', async () => {
  const result = await call({ async listProjects(input) { assert.equal(input.userId, userId); assert.equal(input.limit, 1); return { projetos: [{ id_projeto: userId }] }; } });
  assert.equal(result.pageStatus, 200);
  assert.ok(result.navigation.data.itens.some(item => item.href === '/board-admin'));
});
test('minhas bancas aparece apenas com vínculo contextual e página explícita', async () => {
  const result = await call({ async listMyBoards(input) { assert.equal(input.userId, userId); assert.equal(input.limit, 1); assert.equal(input.cursor, null); return { bancas: [{ id_banca: userId }] }; } });
  assert.equal(result.memberPageStatus, 200);
  assert.ok(result.navigation.data.itens.some(item => item.href === '/my-boards'));
  assert.equal(result.navigation.data.itens.some(item => item.href === '/board-admin'), false);
});
test('sem vínculo ou com acesso negado, navegação não anuncia minhas bancas', async () => {
  for (const boardService of [{ async listMyBoards() { return { bancas: [] }; } }, { async listMyBoards() { throw new HttpError(403, 'BOARD_FORBIDDEN', 'Negado.'); } }]) {
    const result = await call(boardService);
    assert.equal(result.navigation.data.itens.some(item => item.href === '/my-boards'), false);
  }
});
test('sem projeto ou sem autorização, navegação não anuncia coordenação de bancas', async () => {
  for (const boardService of [{ async listProjects() { return { projetos: [] }; } }, { async listProjects() { throw new HttpError(403, 'BOARD_FORBIDDEN', 'Negado.'); } }]) {
    const result = await call(boardService);
    assert.equal(result.navigation.data.itens.some(item => item.href === '/board-admin'), false);
  }
});
test('calendário só aparece quando o servidor devolve uma agenda participante', async () => {
  for (const present of [true, false]) {
    const result = await call({ async listCalendar(input) {
      assert.equal(input.userId, userId); assert.equal(input.limit, 1); assert.equal(input.cursor, null);
      return { apresentacoes: present ? [{ id_banca: userId }] : [] };
    } });
    assert.equal(result.navigation.data.itens.some(item => item.href === '/calendar'), present);
  }
});
