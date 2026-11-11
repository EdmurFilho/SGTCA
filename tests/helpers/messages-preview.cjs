'use strict';

// Ambiente sintético independente. Nunca importa server.js, dotenv ou infraestrutura real.
const express = require('express');
const { randomUUID } = require('node:crypto');
const { createApp } = require('../../src/app');
const { HttpError } = require('../../src/errors');
const {createMemoryAdmin}=require('./active-accounts-admin.cjs');
const {createMessageMemory}=require('./message-history-memory.cjs');
const port = 4318;
const studentId = '123e4567-e89b-42d3-a456-426614174000';
const professorId = '123e4567-e89b-42d3-b456-426614174001';
const projectId = '123e4567-e89b-42d3-a456-426614174002';
let state,memory,messageMemory;
function reset() {
    memory=createMemoryAdmin();messageMemory=createMessageMemory(memory);
    state = { role: 'aluno', readFailures: 0, sendFailures: 0, ambiguousFailures: 0,
        markFailures: 0, denied: false, expired: false, delayMs: 0, sendDelayMs: 0,
        messages: [{ id: randomUUID(), enviado_por: professorId, conteudo: 'Olá! Como está a pesquisa do seu TCA?\nPodemos conversar sobre as referências por aqui.', criado_em: '2026-09-10T13:00:00Z', autor: { nome: 'Orientadora · Demonstração' } }],
        requests: [], keys: new Map() };
}
reset();
const delay = (ms) => new Promise(resolve => setTimeout(resolve, ms));
function authorize() {
    if(state.expired) throw new HttpError(401, 'INVALID_TOKEN', 'Sua sessão expirou.');
    if(state.denied) throw new HttpError(403, 'CHANNEL_FORBIDDEN', 'Você não participa deste canal.');
}
const service = {
    async authenticate(token) {
        if(token !== 'synthetic-local-token') throw new HttpError(401, 'INVALID_TOKEN', 'Sessão de teste inválida.');
        authorize(); return { userId: state.role === 'professor' ? professorId : studentId };
    },
    async getMyProfile() { return { id: state.role === 'professor' ? professorId : studentId, nome: 'Conta sintética', funcao: state.role }; },
    async checkReadiness() {},
    async listStudentMessages(input={}) {
        await delay(state.delayMs);
        if(state.readFailures > 0) { state.readFailures--; throw new HttpError(503, 'TEST_READ', 'Falha sintética de conexão. Tente atualizar.'); }
        memory.tables.mensagens_projeto=state.messages.map(row=>({...row,id_projeto:projectId}));
        const actor=state.role==='professor'?professorId:studentId;
        const result=await messageMemory.query(actor,'listar_mensagens_canal',[projectId,input.limit||30,input.antes||null,input.apos||null]);
        return {projeto:{id:projectId},...result.rows[0].resultado};
    },
    async sendStudentMessage(input) {
        state.requests.push({ key: input.clientRequestId });
        await delay(state.sendDelayMs);
        if(state.sendFailures > 0) {state.sendFailures--; throw new HttpError(503, 'TEST_SEND', 'Falha sintética no envio. Seu texto foi mantido.');}
        let message = state.keys.get(input.clientRequestId);
        if(!message) {
            message = { id: randomUUID(), enviado_por: state.role === 'professor' ? professorId : studentId, conteudo: input.content, criado_em: new Date().toISOString(), autor: { nome: 'Conta sintética' } };
            state.keys.set(input.clientRequestId, message);state.messages.push(message);
        }
        if(state.ambiguousFailures > 0) {state.ambiguousFailures--; throw new HttpError(503, 'TEST_AMBIGUOUS', 'Não foi possível confirmar o envio. Tente novamente.');}
        return message;
    },
    async markStudentMessagesRead(input) {
        if(state.markFailures > 0) {state.markFailures--; throw new HttpError(503, 'TEST_MARK', 'Falha sintética ao confirmar leitura.');}
        memory.tables.mensagens_projeto=state.messages.map(row=>({...row,id_projeto:projectId}));
        const result=await messageMemory.query(state.role==='professor'?professorId:studentId,'confirmar_leitura_canal',[projectId,input.messageIds]);
        return result.rows[0].resultado;
    },
};
service.listProfessorProjectMessages = service.listStudentMessages;
service.sendProfessorProjectMessage = service.sendStudentMessage;
service.markProfessorProjectMessagesRead = service.markStudentMessagesRead;
service.getMessageChannelModel=async({userId,projectId:requested})=>{
    authorize();
    const result=await messageMemory.query(userId,'modelo_canal_mensagens',[requested]);
    return result.rows[0].resultado;
};
service.listMessageChannelMessages=service.listStudentMessages;
service.sendMessageChannelMessage=service.sendStudentMessage;
service.markMessageChannelRead=service.markStudentMessagesRead;
const app = express();
app.use(express.json());
app.get('/__test/state', (_req, res) => res.json({ ...state, keys: [...state.keys.keys()], messages: state.messages.length, projectId }));
app.post('/__test/control', (req, res) => {
    if(req.body.reset) reset();
    for(const key of ['role','readFailures','sendFailures','ambiguousFailures','markFailures','denied','expired','delayMs','sendDelayMs']) {
        if(Object.hasOwn(req.body, key)) state[key] = req.body[key];
    }
    if(req.body.seedCount) for(let i=0; i < Math.min(req.body.seedCount, 120); i++) state.messages.push({ id: randomUUID(), enviado_por: professorId, conteudo: `Mensagem de demonstração ${i + 1}. Texto sintético para testar a leitura do histórico.`, criado_em: new Date(Date.now() + i).toISOString(), autor: { nome: 'Orientadora · Demonstração' } });
    res.json({ ok: true });
});
app.get('/vendor/supabase.js', (_req, res) => res.type('js').set('Cache-Control','no-store').send(`window.supabase={createClient(){return {auth:{async getSession(){return {data:{session:{access_token:'synthetic-local-token',user:{id:'${state.role === 'professor' ? professorId : studentId}'}}}}}}}}};`));
app.use(createApp({
    config: { nodeEnv: 'test', serveStatic: true, trustProxy: false, corsOrigins: [`http://127.0.0.1:${port}`], supabaseUrl: `http://127.0.0.1:${port}`, supabaseAnonKey: 'synthetic-public-key', maxUploadBytes: 15 * 1024 * 1024 },
    service, logger: { log() {}, error() {} },
}));
app.listen(port, '127.0.0.1', () => console.log(`Prévia somente sintética: http://127.0.0.1:${port}/messages`));
