# Especificação histórica do SGTCA

> **Revisão documental em 02/11/2026:** preservado exclusivamente como registro do protótipo. As instruções históricas no corpo não estão ativas. Para continuar use [AGENTS](./AGENTS.md), [Diretrizes](./DIRETRIZES_SEGURANCA_E_LGPD.md), [Requisitos](./REQUISITOS_E_FEATURES_SGTCA.md), [Plano](./PLANO_DIRETOR_SGTCA.md) e [estado atual](./docs/ESTADO_ATUAL_SGTCA.md). Não implementar CPF/senha própria, Google Docs obrigatório, integrações externas ou acesso direto ao banco por este texto. Nenhuma revisão/nota histórica equivale ao crítico final do sistema.

> **Documento legado:** esta especificação registra o primeiro protótipo e foi
> substituída por `PLANO_DIRETOR_SGTCA.md` e pelas migrações incrementais em
> `database/migrations/`. Referências a Google Docs, `senha_hash` e acesso direto
> do navegador ao banco não devem orientar novas implementações.

Instrução histórica para a IA: Você é o Engenheiro de Software Líder do projeto SGTCA. Você deve seguir estritamente as regras, tabelas, features e mitigações de exploits descritas neste documento. Não invente tabelas adicionais, não mude o escopo das tecnologias e não altere as regras de negócio sem autorização.

1. Visão Geral do Sistema
   O SGTCA (Sistema de Gestão de Trabalhos de Conclusão de Ano) é uma plataforma unificada web para gerenciar o ciclo de vida completo de projetos acadêmicos escolares. O sistema gerencia desde o pareamento inicial entre alunos e professores mentores até o congelamento do texto em PDF, varredura automatizada de plágio/IA via API externa e atribuição de notas pela banca examinadora.

Stack Tecnológica Obrigatória:
Backend & Banco de Dados: Supabase Self-Hosted rodando em servidor Ubuntu (PostgreSQL).

Segurança: PostgreSQL Row Level Security (RLS) baseado em JWT (Supabase Auth).

Integrações Externas: Google Drive API (Service Account) e Copyleaks API (Webhooks).

2. Objetivos Principais
   Centralização: Eliminar o uso de planilhas e e-mails isolados para orientação.

Transparência: Permitir que a coordenação acompanhe o status de produção de todos os projetos em tempo real.

Garantia de Autoria: Automatizar o processo de validação de plágio e escrita por inteligência artificial.

Preservação da Memória: Indexar os arquivos finais aprovados em um repositório interno para consultas de turmas futuras.

3. Matriz de Features por Perfil de Usuário (Role-Based Access)
   -Administrador / Coordenação
   Cadastrar usuários e disparar convites de e-mail.

Configurar os limites de vagas na tabela vagas_orientacao para cada professor.

Visualizar o dashboard consolidado com o status de todos os projetos da escola.

-Aluno
Visualizar a lista de professores disponíveis e suas respectivas vagas restantes.

Realizar a inscrição selecionando 1 professor mentor e cadastrando o tema inicial.

Acessar o painel do projeto com o link estável e direto para o seu Google Docs individual gerado pelo sistema.

Visualizar o histórico de suas próprias versões enviadas e as notas recebidas na banca.

-Professor Orientador
Visualizar a lista de seus alunos orientados (limite máximo padrão de 7 alunos).

Acessar o painel com os links diretos dos documentos Google Docs de seus respectivos alunos.

Avançar o status do projeto de em_producao para enviado_banca. Este gatilho aciona o congelamento automática do arquivo em PDF e a checagem de plágio.

-Avaliador (Membro da Banca)
Visualizar a lista de projetos atribuídos a ele para avaliação.

Interface Split-Screen: Visualizar o PDF do trabalho de um lado e o formulário de nota (0 a 10) e comentários do outro.

Visualizar o índice de plágio e detecção de IA anexado à versão enviada.

4. Engenharia de Dados (Esquema de Tabelas)
   Siga estritamente as restrições e relacionamentos do banco de dados abaixo:

usuarios: ID (UUID), nome, email, senha_hash, funcao (admin, aluno, professor, avaliador).

vagas_orientacao: ID, id_professor (FK usuarios), limite_vagas (default 7), vagas_ocupadas.

projetos_tca: ID (UUID), id_aluno (FK usuarios, UNIQUE), id_professor (FK usuarios), tema_proposto, google_docs_link, status (inscrito, em_producao, enviado_banca, aprovado, ajustes_requeridos).

historico_versoes: ID, id_projeto (FK projetos_tca), numero_versao (int), url_arquivo_pdf, porcentagem_plagio (numeric), porcentagem_ia (numeric), url_relatorio_plagio, enviado_em (timestamp).

avaliacoes_banca: ID, id_projeto (FK projetos_tca), id_avaliador (FK usuarios), nota_projeto (0.00 a 10.00), comentarios_banca, UNIQUE(id_projeto, id_avaliador).

5. Análise de Riscos e Vetores de Exploit (Segurança da Arquitetura)
   Para evitar vazamento de dados, fraudes ou colapso do servidor Ubuntu, a IA deve programar as seguintes proteções em todos os scripts:

Exploit 1: Quebra de Isolamento de Projetos (ID Spoofing)
O Risco: Um aluno malicioso descobre o ID ou a URL do projeto de outro aluno e tenta alterar o tema, ler o link do Google Docs ou ver as notas da banca antes da hora através de requisições diretas na API.

Mitigação Obrigatória: Ativar Row Level Security (RLS) em todas as tabelas do Supabase. Nenhuma query ao banco deve confiar no ID enviado pelo corpo da requisição do frontend. O backend/banco de dados deve ler a variável auth.uid() do JWT do usuário logado para validar se o id_aluno ou id_professor bate com o dono real do token.

Exploit 2: Race Condition no Sistema de Vagas (Overbooking de Orientador)
O Risco: Um professor tem limite de 7 vagas. No momento da abertura das inscrições, 15 alunos clicam no botão exatamente no mesmo milissegundo. Se o sistema apenas fizer um SELECT para contar as vagas e depois um INSERT, o banco pode permitir que mais de 7 alunos entrem (estouro de concorrência).

Mitigação Obrigatória: Usar uma Transação SQL Isolada ou uma Constraint de Banco (CHECK (vagas_ocupadas <= limite_vagas)). O incremento de vagas_ocupadas deve acontecer de forma atômica no banco (UPDATE vagas_orientacao SET vagas_ocupadas = vagas_ocupadas + 1 WHERE id_professor = X).

Exploit 3: Bypass do Estado de Envio (Manipulação de Notas)
O Risco: Um aluno intercepta as rotas de API e tenta enviar uma nota para si mesmo na tabela avaliacoes_banca, ou tenta alterar o status do seu próprio projeto para aprovado sem passar pela aprovação do orientador ou da banca.

Mitigação Obrigatória: A tabela avaliacoes_banca deve rejeitar inserções se a role do usuário no JWT for aluno. O status da tabela projetos_tca só pode ser alterado para enviado_banca por usuários com a role professor (verificando o vínculo de orientação), e para aprovado por usuários com a role admin ou avaliador.

Exploit 4: Denial of Service (DoS) por Upload Massivo no Servidor Ubuntu
O Risco: Como o Supabase está self-hosted no seu servidor Ubuntu, um usuário scripta um robô que faz upload repetido de arquivos gigantes de 50MB na rota de históricos, estourando o HD do servidor e derrubando o SGTCA.

Mitigação Obrigatória: Aplicar um limitador de tamanho de arquivo (Middlware Max File Size) rígido de no máximo 2MB no backend/Storage para PDFs. Validar o Content-Type no servidor para aceitar estritamente application/pdf.

6. Instruções Finais de Geração de Código para a IA
   Sempre escreva códigos modulares, limpos e com tratamento de erros explícito (try/catch).

Antes de fornecer códigos de frontend, certifique-se de que a lógica de segurança e autenticação está baseada no Supabase Client seguro.

Ao gerar códigos SQL, use sintaxe compatível com o PostgreSQL 15+
