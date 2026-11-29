'use strict';
// F3-F: frases legíveis da auditoria, montadas a partir do código do evento (acao) e de poucos metadados seguros.
// Regras: (1) só usa números, estados e rótulos curtos; nunca texto livre (motivo, justificativa, comentário, texto,
// parecer, senha), que a consulta já omite; (2) nunca mostra identificadores; (3) código sem frase própria cai num
// formato genérico legível ("Área · ação"). Serve ao navegador (window.MetisAuditoria) e aos testes (module.exports).
(function (root) {
    const AREAS = Object.freeze({
        acervo: 'Acervo', auditoria: 'Auditoria', banca: 'Bancas', campanha: 'Campanhas', campanhas: 'Campanhas', canal: 'Mensagens',
        comentario: 'Comentários', comunicado: 'Comunicados', conferencia: 'Conferência de documentos', conta: 'Contas',
        correcao: 'Correções', correcoes: 'Correções', documento: 'Documentos', estrutura: 'Estrutura acadêmica', funcao: 'Funções',
        lembrete_inscricao: 'Lembretes de inscrição', lgpd: 'Privacidade', orientador: 'Orientadores', painel: 'Servidor',
        parecer: 'Pareceres', permissao: 'Gestão de permissões', permissoes: 'Gestão de permissões', prazo: 'Prazos', projeto: 'Projetos', projetos: 'Projetos',
        relatorio: 'Relatórios', retencao: 'Retenção de dados', versao: 'Versões',
    });
    const POSICAO = Object.freeze({ orientador: 'do orientador', especialista: 'do especialista', terceiro: 'do terceiro membro' });
    const JANELA = Object.freeze({ suspender: 'suspendeu a janela de avaliação de uma banca', retomar: 'retomou a janela de avaliação de uma banca', encerrar: 'encerrou a janela de avaliação de uma banca', reabrir: 'reabriu a janela de avaliação de uma banca' });
    const ESCOPO = Object.freeze({ global: ' para a escola inteira', ciclo: ' para um ciclo', turma: ' para uma turma', campanha: ' para uma campanha' });
    const PEDIDO = Object.freeze({ backup_agora: 'um backup agora', verificar_backup: 'a verificação do último backup', aprovar_deploy: 'a aprovação de uma publicação pendente', reiniciar_api: 'o reinício da API', reiniciar_worker: 'o reinício do processador de documentos' });
    const num = (m, key) => (typeof m?.[key] === 'number' && Number.isFinite(m[key]) && m[key] >= 0 ? m[key] : null);
    const plural = (n, um, varios) => `${n} ${n === 1 ? um : varios}`;
    const com = (n, um, varios) => (n === null ? '' : ` (${plural(n, um, varios)})`);
    const FORMATO = Object.freeze({ csv: ' em CSV', xlsx: ' em Excel' });

    // Cada entrada devolve a frase SEM o sujeito ("criou uma conta"); `m` são os metadados já filtrados pelo servidor.
    const FRASES = Object.freeze({
        'acervo.arquivo_acessado': () => 'abriu o arquivo de um item do acervo',
        'acervo.arquivo_descartado': () => 'descartou um arquivo enviado ao acervo',
        'acervo.arquivo_recebido': () => 'enviou um arquivo para um item do acervo',
        'acervo.arquivo_removido_armazenamento': () => 'removeu do armazenamento um arquivo do acervo',
        'acervo.arquivo_reservado': () => 'reservou o envio de um arquivo ao acervo',
        'acervo.autorizacao_concedida': () => 'registrou a autorização para publicar um trabalho no acervo',
        'acervo.autorizacao_negada': () => 'registrou que um trabalho não foi autorizado para o acervo',
        'acervo.autorizacao_revogada': () => 'revogou a autorização para publicar um trabalho no acervo',
        'acervo.copia_versao_final_autorizada': () => 'copiou a versão final de um trabalho para o acervo',
        'acervo.item_excluido': () => 'excluiu um item do acervo',
        'acervo.item_preparado_projeto': () => 'preparou um item do acervo a partir de um trabalho',
        'acervo.item_publicado': () => 'publicou um item no acervo',
        'acervo.item_republicado': () => 'publicou de novo um item do acervo',
        'acervo.item_retirado': () => 'retirou um item do acervo',
        'acervo.limpeza_reivindicada': () => 'iniciou a limpeza de arquivos pendentes do acervo',
        'acervo.rascunho_criado': () => 'criou o rascunho de um item do acervo',
        'acervo.rascunho_editado': () => 'editou o rascunho de um item do acervo',
        'acervo.retirada_aplicada': m => `aplicou a retirada de itens do acervo${com(num(m, 'itens_retirados'), 'item', 'itens')}`,
        'acervo.retirada_cancelada': () => 'cancelou a retirada agendada de um item do acervo',
        'acervo.retirada_solicitada': () => 'pediu a retirada de um item do acervo',
        'auditoria.consultada': () => 'consultou a auditoria',
        'auditoria.paginada': () => 'viu mais eventos da auditoria',
        'auditoria.exportada': m => `exportou eventos da auditoria${com(num(m, 'linhas'), 'linha', 'linhas')}`,
        'banca.agenda_configurada': () => 'configurou a agenda de uma banca',
        'banca.aprovacao_registrada': () => 'registrou a aprovação de um trabalho pela banca',
        'banca.ausencia_membro_registrar': m => `registrou a ausência de um membro da banca${POSICAO[m?.posicao] ? ` (${POSICAO[m.posicao].replace(/^do /, '')})` : ''}`,
        'banca.ausencia_membro_cancelar': () => 'cancelou o registro de ausência de um membro da banca',
        'banca.avaliacao_alterada_coordenacao': () => 'alterou uma avaliação de banca pela coordenação',
        'banca.avaliacao_confirmada': () => 'confirmou a avaliação de um trabalho como membro da banca',
        'banca.avaliacao_rascunho_salvo': () => 'salvou o rascunho de uma avaliação de banca',
        'banca.documento.download_autorizado': () => 'baixou o documento de um trabalho para a banca',
        'banca.documento.entrega_v2_autorizada': () => 'abriu o documento de um trabalho para a banca',
        'banca.documento.previa_autorizada': () => 'abriu a prévia de um trabalho para a banca',
        'banca.gate_autorizado': () => 'autorizou o uso da versão de um trabalho pela banca',
        'banca.janela_avaliacao_controlada': m => JANELA[m?.acao] || 'alterou a janela de avaliação de uma banca',
        'banca.liberacao_configurada': () => 'configurou a liberação de leitura e avaliação de uma banca',
        'banca.modelo_avaliacao_aplicado': () => 'aplicou um modelo de avaliação a uma banca',
        'banca.modelo_avaliacao_salvo': () => 'salvou um modelo de avaliação',
        'banca.preparada': () => 'preparou uma banca',
        'banca.resultado_liberar_aluno': () => 'liberou o resultado da banca para o aluno',
        'banca.resultado_ocultar_aluno': () => 'ocultou o resultado da banca do aluno',
        'banca.resultado_registrar_reprovacao': () => 'registrou a reprovação de um trabalho na banca',
        'banca.resultado_registrar_revogacao': () => 'registrou a revogação do resultado de uma banca',
        'banca.resultado_cancelar_situacao': () => 'cancelou a situação especial registrada no resultado de uma banca',
        'banca.rubrica_configurada': () => 'configurou a rubrica de uma banca',
        'banca.rubrica_publicada': () => 'publicou a rubrica de uma banca',
        'banca.versao_congelada': () => 'congelou a versão do trabalho para a banca',
        'campanha.assistente_concluido': m => `concluiu o assistente de nova campanha${num(m, 'turmas') !== null ? ` com ${plural(num(m, 'turmas'), 'turma', 'turmas')}` : ''}`,
        'campanha.configurada': m => (m?.estado_novo ? `mudou a situação de uma campanha para ${String(m.estado_novo).replace(/_/g, ' ')}` : 'alterou a configuração de uma campanha'),
        'campanha.criada': () => 'criou uma campanha',
        'campanha.elegibilidade_definida': () => 'definiu quais turmas podem se inscrever numa campanha',
        'campanha.estrutura_copiada': () => 'copiou a estrutura de uma campanha anterior',
        // F4-P (111): só a marca e quantos marcados; nunca o aluno nem o motivo.
        'campanha.inscricao_antecipada_definida': m => (m?.definida === false ? 'tirou a data da inscrição antecipada de uma campanha' : 'definiu a data da inscrição antecipada de uma campanha'),
        'campanha.inscricao_cancelada': () => 'cancelou uma inscrição em campanha',
        'campanha.inscricao_confirmada': () => 'confirmou uma inscrição em campanha',
        'campanha.inscricao_reatribuida': () => 'passou uma inscrição para outro orientador',
        'campanha.legado_identificado': () => 'identificou uma campanha do sistema anterior',
        'campanha.legado_inscricoes_recuperadas': () => 'recuperou inscrições de uma campanha do sistema anterior',
        'campanha.oferta_configurada': m => `configurou as vagas de um orientador numa campanha${num(m, 'capacidade') !== null ? ` (${plural(num(m, 'capacidade'), 'vaga', 'vagas')})` : ''}`,
        'campanha.rascunho_salvo': () => 'salvou o rascunho de uma campanha',
        'campanha.reinscricao_coordenacao': () => 'fez uma nova inscrição de aluno pela coordenação',
        'campanha.vaga_garantida_desmarcada': m => `tirou a vaga garantida de um aluno numa campanha${num(m, 'alunos_marcados') !== null ? ` (${plural(num(m, 'alunos_marcados'), 'aluno continua', 'alunos continuam')} com vaga garantida)` : ''}`,
        'campanha.vaga_garantida_marcada': m => `marcou um aluno com vaga garantida numa campanha${num(m, 'alunos_marcados') !== null ? ` (${plural(num(m, 'alunos_marcados'), 'aluno', 'alunos')} com vaga garantida)` : ''}`,
        'canal.arquivo_consultado': () => 'consultou mensagens antigas de um trabalho',
        'canal.leitura_confirmada': m => `marcou como lidas as mensagens de um trabalho${com(num(m, 'quantidade'), 'mensagem', 'mensagens')}`,
        'comentario.rascunho': () => 'salvou o rascunho de um comentário de orientação',
        'comentario.publicar': () => 'publicou um comentário de orientação',
        'comentario.responder': () => 'respondeu a um comentário de orientação',
        'comentario.resolver': () => 'marcou um comentário de orientação como resolvido',
        'comentario.reabrir': () => 'reabriu um comentário de orientação',
        'comunicado.encerrado': () => 'encerrou um comunicado',
        'comunicado.publicado': () => 'publicou um comunicado',
        'conferencia.item_alterado': () => 'alterou um item da lista de conferência de documentos',
        'conferencia.item_criado': () => 'criou um item na lista de conferência de documentos',
        'conferencia.item_removido': () => 'removeu um item da lista de conferência de documentos',
        'conferencia.itens_reordenados': () => 'mudou a ordem dos itens da conferência de documentos',
        'conta.acesso_redefinido': () => 'redefiniu o acesso de uma conta',
        'conta.atualizada': () => 'atualizou os dados de uma conta',
        'conta.criada': m => `criou ${m?.tipo ? `uma conta de ${String(m.tipo).replace(/_/g, ' ')}` : 'uma conta'}`,
        'conta.desativada': () => 'desativou uma conta',
        'conta.excluida': () => 'excluiu uma conta (dados pessoais substituídos)',
        'conta.importacao_lote': m => { const criadas = num(m, 'criadas'), linhas = num(m, 'linhas'); return `importou contas por planilha${criadas === null || linhas === null ? '' : ` (${plural(criadas, 'conta criada', 'contas criadas')} de ${plural(linhas, 'linha', 'linhas')})`}`; },
        'conta.mfa_redefinida': () => 'redefiniu a verificação em duas etapas de uma conta',
        'conta.reativada': () => 'reativou uma conta',
        'conta.senha_alterada': m => (m?.obrigatoria === true ? 'trocou a senha provisória' : 'trocou a própria senha'),
        'conta.sessoes_encerradas': () => 'encerrou as sessões abertas de uma conta',
        'correcao.marca_aluno': () => 'atualizou a marca de uma correção de trabalho',
        'correcoes.acompanhamento_consultado': () => 'consultou o acompanhamento de correções de um trabalho',
        'documento.conferencia_registrada': m => `registrou a conferência dos documentos de um trabalho${com(num(m, 'itens'), 'item', 'itens')}`,
        'documento.conversao_concluida': () => 'concluiu a conversão de um documento',
        'documento.conversao_limpeza_atestada': () => 'confirmou a limpeza dos arquivos de uma conversão',
        'documento.conversao_limpeza_ignorada': () => 'dispensou a limpeza dos arquivos de uma conversão',
        'documento.conversao_limpeza_reivindicada': () => 'iniciou a limpeza dos arquivos de uma conversão',
        'documento.conversao_reservada': () => 'reservou a conversão de um documento',
        'documento.download_autorizado': () => 'baixou o documento de um trabalho',
        'documento.entrega_v2_autorizada': () => 'abriu o documento de um trabalho',
        'documento.limpeza_atestada': () => 'confirmou a limpeza de arquivos de documentos',
        'documento.limpeza_reivindicada': () => 'iniciou a limpeza de arquivos de documentos',
        'documento.preparacao_confirmar': () => 'confirmou a preparação de um documento',
        'documento.preparacao_descartar': () => 'descartou a preparação de um documento',
        'documento.preparacao_limpeza_atestada': () => 'confirmou a limpeza de uma preparação de documento',
        'documento.preparacao_limpeza_reivindicada': () => 'iniciou a limpeza de uma preparação de documento',
        'documento.preparacao_previa': () => 'gerou a prévia de um documento',
        'documento.preparacao_previa_v2': () => 'gerou a prévia de um documento',
        'documento.preparacao_recebida': () => 'enviou um documento para preparação',
        'documento.preparacao_reservada': () => 'reservou o envio de um documento para preparação',
        'documento.previa_autorizada': () => 'abriu a prévia de um documento',
        'documento.upload_confirmado': () => 'confirmou o envio de um documento',
        'documento.upload_reservado': () => 'reservou o envio de um documento',
        'estrutura.aluno_vinculado': () => 'vinculou um aluno a uma turma',
        'estrutura.ciclo_criado': () => 'criou um ciclo acadêmico',
        'estrutura.etapa_criada': () => 'criou uma etapa de ensino',
        'estrutura.turma_criada': () => 'criou uma turma',
        'estrutura.turma_ativada': () => 'disponibilizou a turma no ciclo',
        'estrutura.turma_classificada': () => 'associou a turma à série escolar',
        'estrutura.series_ordenadas': () => 'alterou a ordem das séries',
        'estrutura.turma_arquivada': () => 'arquivou a turma',
        'estrutura.turma_trocada': () => 'alterou a turma do aluno',
        'estrutura.passagem_aluno': () => 'registrou o resultado da passagem de ano',
        'estrutura.passagem_turma_registrada': m => `registrou a passagem de ano de uma turma${com(num(m, 'total'), 'aluno', 'alunos')}`,
        'estrutura.passagem_desfeita': m => `desfez a passagem de ano de uma turma${com(num(m, 'total'), 'aluno', 'alunos')}`,
        'estrutura.passagem_aluno_desfeita': () => 'desfez o resultado da passagem de ano de um aluno',
        'estrutura.turma_permanente_ativada': () => 'ativou uma turma no catálogo permanente',
        'estrutura.turma_permanente_arquivada': () => 'arquivou uma turma do catálogo permanente',
        'estrutura.matricula_permanente_alterada': () => 'alterou a matrícula de um aluno',
        'estrutura.unidade_criada': () => 'criou uma unidade',
        'funcao.concedida': m => (m?.criacao_conta === true ? 'concedeu a função inicial de uma conta nova' : `concedeu uma função a uma pessoa${ESCOPO[m?.escopo_tipo] || (m?.global === true ? ESCOPO.global : '')}`),
        // 100 (F3-X): desativar uma conta encerra as funções dela; a 100 encerrou também o resíduo das contas já desativadas.
        'funcao.encerrada': m => (m?.causa === 'conta_desativada' ? 'encerrou uma função de uma pessoa ao desativar a conta dela' : 'encerrou uma função de uma pessoa'),
        'funcao.encerradas_contas_inativas': m => `encerrou as funções que continuavam abertas em contas já desativadas${com(num(m, 'atribuicoes'), 'função', 'funções')}`,
        'funcao.legado_migrada': () => 'migrou uma função do sistema anterior',
        'funcao.revogada': () => 'revogou uma função de uma pessoa',
        'lembrete_inscricao.enviado': m => `enviou o lembrete de inscrição${num(m, 'destinatarios') !== null ? ` a ${plural(num(m, 'destinatarios'), 'aluno', 'alunos')}` : ''}`,
        'lgpd.dados_exportados': () => 'baixou a exportação dos próprios dados',
        'orientador.apresentacao_apagada': () => 'apagou a apresentação de um orientador',
        'orientador.foto_enviada': () => 'enviou a foto de um orientador',
        'orientador.foto_removida': () => 'removeu a foto de um orientador',
        'orientador.linha_interesse_alterada': () => 'alterou a linha de interesse de um orientador',
        'painel.acao_pedida': m => `pediu ${PEDIDO[m?.acao] || 'uma ação'} no servidor`,
        'painel.ativado': () => 'ativou o painel do servidor neste dispositivo',
        'painel.codigo_incorreto': () => 'errou o código de ativação do painel do servidor',
        'painel.encerrado': () => 'encerrou o painel do servidor',
        'painel.outro_dispositivo': () => 'tentou abrir o painel do servidor enquanto ele estava aberto em outro dispositivo',
        'parecer.publicado': () => 'publicou um parecer sobre uma versão de trabalho',
        'parecer.rascunho_salvo': () => 'salvou o rascunho de um parecer',
        'parecer.visto_pelo_aluno': () => 'abriu o parecer sobre a própria versão',
        // 098: mudança de regra feita por migração (ator "O sistema"). Só rótulos conhecidos; códigos desconhecidos viram a frase base.
        'permissao.funcao_padrao': m => (m?.funcao === 'coordenacao' && m?.permissao === 'banca.gerenciar'
            ? 'passou a dar à coordenação, por padrão, a permissão de gerenciar bancas'
            : 'passou a dar uma permissão a uma função por padrão'),
        'permissoes.primeiro_gestor': () => 'registrou o primeiro gestor de permissões',
        'prazo.alterado': () => 'alterou a data de um prazo',
        'prazo.cancelado': () => 'cancelou um prazo',
        'prazo.criado': () => 'criou um prazo',
        'prazo.prorrogacao_revogada': () => 'desfez a prorrogação de um prazo',
        'prazo.prorrogado': m => `prorrogou um prazo${num(m, 'projetos') !== null ? ` para ${plural(num(m, 'projetos'), 'trabalho', 'trabalhos')}` : ''}`,
        'prazo.relacao_exportada': () => 'exportou a relação de prazos de uma campanha',
        'projeto.arquivado': () => 'arquivou um trabalho',
        'projeto.arquivo_consultado': () => 'consultou o histórico de um trabalho arquivado',
        'projeto.orientador_trocado': () => 'trocou o orientador de um trabalho',
        'projeto.producao_excecao_liberada': () => 'liberou a produção de um trabalho por exceção',
        'projeto.producao_lote_liberada': m => `liberou a produção de trabalhos em lote${com(num(m, 'quantidade'), 'trabalho', 'trabalhos')}`,
        'projeto.reativado': () => 'reativou um trabalho arquivado',
        'projeto.tema_alterado': () => 'alterou o tema de um trabalho',
        'projeto.versao_final_confirmada': m => `confirmou a versão final de um trabalho${num(m, 'numero_versao') !== null ? ` (versão ${num(m, 'numero_versao')})` : ''}`,
        'projeto.workspace_reconciliado': () => 'reconciliou os arquivos de um trabalho',
        'projetos.exportados': m => `exportou a lista de trabalhos${FORMATO[m?.formato] || ''}${com(num(m, 'quantidade'), 'trabalho', 'trabalhos')}`,
        'relatorio.acervo_consultado': () => 'consultou o relatório do acervo',
        'relatorio.ata_banca_gerada': () => 'gerou a ata de uma banca',
        'relatorio.bancas_consultado': () => 'consultou o relatório de bancas',
        'relatorio.inscricoes_consultado': () => 'consultou o relatório de inscrições',
        'retencao.definida': () => 'definiu um prazo de retenção de dados',
        'versao.pdf_legado_classificada': () => 'classificou uma versão em PDF do sistema anterior',
        'versao.textos_comparados': () => 'comparou o texto de duas versões de um trabalho',
    });

    function rotuloArea(prefixo) {
        if (AREAS[prefixo]) return AREAS[prefixo];
        const texto = String(prefixo).replace(/_/g, ' ');
        return texto.charAt(0).toUpperCase() + texto.slice(1);
    }
    // Formato genérico: "Área · ação em palavras" a partir do próprio código. Só letras, números, ponto e sublinhado.
    function generica(codigo) {
        const limpo = String(codigo || '').replace(/[^a-z0-9_.]/gi, '').slice(0, 80);
        if (!limpo) return 'registrou um evento sem descrição';
        const [prefixo, ...resto] = limpo.split('.');
        const acao = resto.join(' · ').replace(/_/g, ' ');
        return acao ? `registrou um evento de ${rotuloArea(prefixo)} (${acao})` : `registrou um evento de ${rotuloArea(prefixo)}`;
    }
    function sujeito(evento) {
        if (evento?.ator_tipo === 'usuario') { const nome = String(evento.ator || '').trim(); return nome || 'Uma pessoa'; }
        return 'O sistema';
    }
    // Devolve { frase, generica, area }. Nunca lança: metadados ausentes ou estranhos viram a frase base.
    function frase(evento) {
        const codigo = String(evento?.acao || '');
        let corpo = null, propria = false;
        const montar = Object.hasOwn(FRASES, codigo) ? FRASES[codigo] : null;
        if (montar) { try { corpo = montar(evento?.metadados && typeof evento.metadados === 'object' ? evento.metadados : {}); propria = typeof corpo === 'string' && corpo.length > 0; } catch { corpo = null; } }
        if (!propria) corpo = generica(codigo);
        const sistema = evento?.ator_tipo !== 'usuario';
        const quem = sujeito(evento);
        return { frase: `${quem} ${corpo}.`, generica: !propria, area: rotuloArea(codigo.split('.')[0]), sistema };
    }
    const api = { frase, FRASES, AREAS };
    if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.MetisAuditoria = api;
})(typeof window !== 'undefined' ? window : globalThis);
