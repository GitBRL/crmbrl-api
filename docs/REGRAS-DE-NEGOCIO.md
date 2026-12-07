# Regras de negócio — BRL CRM

Fonte de verdade das regras do produto. A API (`crmbrl-api`) é a única camada que as
aplica; o front só as reflete. Cada regra tem um código (`R<n>.<m>`) para ser citada
em testes, commits e chamados. Até a R10 o número é o da seção; as regras da Fase 2
continuam a sequência dos códigos (R11 a R15) nas seções 14 a 18, depois da convenção,
da matriz e dos cenários da Fase 1 (seções 11 a 13, que mantêm o número porque o código
as cita).

Esta versão cobre a **Fase 1 — núcleo do CRM** e a **primeira parte da Fase 2 (Onda
A)**: arquivos, atendimento omnichannel, gateway de WhatsApp próprio, chat do site,
e-mail, Instagram e Messenger, tempo real e chat interno da equipe; e a **segunda parte
da Fase 2 (Onda B)**: importação de contatos (R16), disparos (R17), chatbot (R18) e
automações (R19), nas seções 21 a 26, a **Onda G** (SDR com IA, R31) na seção 43 e a **Onda H** (integrações por aplicativo, R32) na seção 44. As fases seguintes estão em [ROADMAP.md](ROADMAP.md)
e ganham seções aqui quando forem detalhadas.

> Atualizado em 2026-10-30. Regras marcadas com **(proposta)** dependem de validação do
> negócio e podem mudar sem quebrar o resto. Trechos marcados com **Ajuste da
> implementação (2026-10-20)** registram o que a implementação da Fase 1 precisou
> definir ou mudar em relação ao texto original da regra; os marcados só com **Ajuste**
> e a data, mudanças pedidas depois; os marcados com **Ajuste da Onda A
> (2026-10-26)**, o que a Fase 2 mudou nas regras da Fase 1.

---

## 1. Papéis, setores e hierarquia

O **papel** é só o nível; o **setor** (a "área") da pessoa é um dado à parte, obrigatório
para Líder e Membro e vazio para Admin e C-level (o banco garante). Rótulos: Admin,
C-level, "Líder " + nome do setor (ex.: "Líder Comercial") e, para o membro, o nome do
setor (ex.: "Comercial").

| Papel | Setor | Nível | Líder obrigatório |
| --- | --- | --- | --- |
| `ADMIN` | — (Sistema) | administrador | não tem |
| `C_LEVEL` | — (Diretoria) | diretoria | não tem |
| `LIDER` | obrigatório | líder | um `C_LEVEL` ativo |
| `MEMBRO` | obrigatório | membro | um `LIDER` ativo **do mesmo setor** |

Setores de base (chave → nome inicial): `MARKETING` → Marketing, `COMERCIAL` → Comercial,
`CS` → Customer Success. Até 10/11/2026 o papel misturava nível e área (`LIDER_COMERCIAL`,
`COMERCIAL`, `LIDER_MARKETING`, `MARKETING`, `LIDER_CS`, `CS`); a migration `setores`
converteu `LIDER_X` → (`LIDER`, `X`) e `X` → (`MEMBRO`, `X`).

- **R1.1** E-mail único, comparado sem diferença de maiúsculas; gravado aparado e em
  minúsculas.
- **R1.2** O líder de um membro é um líder **do mesmo setor** e ativo. O líder de um líder
  é um C-level ativo (o "C-level responsável"). Admin e C-level não têm líder nem setor.
- **R1.3** Mudar o papel ou o setor revalida a hierarquia. Um líder com liderados não pode
  deixar de ser líder (nem mudar de setor) enquanto houver liderados: o erro lista quem
  precisa de novo líder.
- **R1.4** Sempre existe pelo menos um Admin ativo: o último não pode ser desligado nem
  rebaixado.
- **R1.5** Só o Admin cria, edita, desliga, reativa e redefine senha de usuários. C-level
  vê todos; líder vê a própria equipe; membro vê a si mesmo.
- **R1.6** **Setores:** os três de base e os criados por Admin e C-level. Cada setor tem
  chave (imutável, gravada em todos os registros "de área": usuários, funis, rodízio,
  filas, respostas rápidas, disparos, chatbot, automações, importação), nome, descrição,
  cor (um tom do selo do design system: `ciano`, `menta`, `lima`, `coral`, `neutro`) e
  ordem. Todo usuário autenticado lista os setores ativos (as opções dos seletores).
  Comportamentos que nasceram presos a um setor de base continuam presos à chave dele
  (Financeiro e régua: CS e Comercial; SDR e passagens padrão; painéis de Marketing,
  Comercial, CS e Financeiro do BI). Um setor criado ganha o genérico: funis e negócios,
  rodízio, equipe, filas de atendimento e respostas rápidas (o Marketing continua fora do
  Atendimento), disparos, automações e chatbot por setor, importação, canal no chat
  interno e, no BI, os painéis de Atendimento e SDR pelo seu setor.
- **R1.7** **Criar setor** (só Admin e C-level): nome, descrição, cor, ordem, **líderes**
  e **C-level responsável** (obrigatório quando há líderes). Numa transação só: o setor, o
  **funil-base** dele (nome do setor; etapas Novo (2d) → Em andamento (7d), Ganho,
  Perdido), a regra de rodízio e a promoção dos líderes escolhidos a `LIDER` do setor,
  respondendo ao C-level responsável. Os líderes precisam ser pessoas ativas; quem tem
  liderados não muda de setor (R1.3): a criação inteira é recusada (409) com a lista de
  quem precisa de novo líder. **Ajuste (2026-11-10):** como líder de um setor novo só se
  aceita quem hoje é `LIDER` ou `MEMBRO` — Admin e C-level não mudam de papel ao criar um
  setor (422 `R1.7`, `detalhes.recusados: [{id, nome, papel}]`); o C-level responsável não
  pode estar na lista de líderes (422 `R1.2`, `campo: 'lideres'`). Nada é criado.
- **R1.8** O **nome** é único entre os setores ativos, sem diferenciar maiúsculas nem
  acentos (409). A **chave** é gerada do nome na criação — maiúsculas, sem acento, `_` no
  lugar de espaços e símbolos, até 40 caracteres — e ganha `_2`, `_3`… se já existir (ou se
  for um valor reservado dos filtros, como `GLOBAL` e `SEM_AREA`). Ex.: "Pós-venda" →
  `POS_VENDA`.
- **R1.9** Só um setor **ativo** vale para registros novos ou alterados (usuário, funil,
  fila, resposta rápida, campanha, modelo, fluxo, automação, rodízio da importação) e para
  reativar funil, fila ou usuário: setor inexistente ou inativo → 422.
- **R1.10** **Desativar** (Admin e C-level): os setores de base nunca; um setor criado só
  vazio — sem pessoas ativas, funis ativos nem filas de atendimento ativas (409 com as
  listas). Inativo, ele some das listas de escolha e continua nos registros antigos.
  Reativar devolve o setor às listas, se o nome continuar único entre os ativos.
- **R1.11** **Editar** (Admin e C-level): nome, descrição, cor e ordem — também dos setores
  de base. A chave não muda. O canal do setor no chat interno acompanha o nome. Toda
  criação, edição, desativação e reativação é auditada (`setor.*`).

## 2. Autenticação e sessões

- **R2.1** Login por e-mail e senha. Senha com 8 a 128 caracteres. Hash **scrypt** nativo
  do Node (`N=32768, r=8, p=3`, chave de 64 bytes, sal de 16 bytes), gravado como
  `scrypt$N$r$p$sal$hash` para permitir trocar parâmetros no futuro.
- **R2.2** A sessão é um token aleatório de 32 bytes, entregue no cookie `crmbrl_sessao`
  (`HttpOnly`, `SameSite=Lax`, `Path=/`, `Secure` em produção). **U4 (2026-11-12):** quando o cookie é
  `Secure` ele se chama `__Host-crmbrl_sessao` (o navegador só o aceita de https, sem `Domain`, e um
  subdomínio não consegue plantar um igual); em http local continua `crmbrl_sessao`. A troca de nome desloga
  todo mundo uma vez. `POST /auth/sessoes/encerrar-outras` encerra as outras sessões da própria pessoa
  (menos a atual), audita `usuario.sessoes_encerradas` e tem botão no Meu perfil. Toda resposta de
  `/api/v1/*` leva `Cache-Control: no-store` (download de arquivo, widget e gravação têm política própria). O banco guarda só o SHA-256
  do token. Expira após 7 dias sem uso e, em qualquer caso, 30 dias após o login. O uso
  renova a validade (gravando no máximo uma vez a cada 5 minutos).
- **R2.3** Credenciais erradas devolvem sempre a mesma mensagem genérica. Usuário
  desligado com senha correta recebe "Acesso desativado. Fale com o administrador."
- **R2.4** A cada requisição, a sessão só vale se o usuário estiver ativo: desligar alguém
  corta o acesso **na hora**, e todas as sessões dele são revogadas.
- **R2.5** Força bruta: 5 falhas para o mesmo e-mail em 15 minutos bloqueiam esse e-mail
  por 15 minutos (HTTP 429), mesmo com a senha certa. Limite adicional de 30 tentativas
  por IP em 15 minutos. Toda tentativa fica registrada.
  **Ajuste da implementação (2026-10-20):** no limite por IP contam só as tentativas
  **sem sucesso** (para não travar um escritório inteiro atrás do mesmo IP); um login
  com sucesso zera as falhas do e-mail; a senha atual errada na troca de senha conta
  como falha.
  **Ajuste U4 (2026-11-12):** (a) tentativa recusada por já estar bloqueada (`BLOQUEADO_EMAIL` ou
  `BLOQUEADO_IP`) fica registrada, mas **não conta** no limite por IP nem renova o bloqueio; (b) a conferência
  do bloqueio e o registro da tentativa são **serializados** por IP e por e-mail (travas do banco) antes do
  hash lento da senha: N requisições simultâneas não furam o limite de 5 (a tentativa é gravada como falha
  provisória e trocada pelo desfecho real); vale também para a segunda etapa do 2FA (R2.11); (c) o IP é o
  do cliente: o Caddy só confia em `X-Forwarded-For` vindo da rede privada e repassa um único valor (veja
  `docs/DEPLOY-RAILWAY.md`).
- **R2.6** Primeiro acesso: se não existe nenhum usuário, a API cria o Admin a partir de
  `ADMIN_EMAIL`, `ADMIN_NOME` e `ADMIN_SENHA_INICIAL`, com troca de senha obrigatória.
- **R2.7** Com troca de senha pendente, só funcionam `auth/eu`, `auth/senha` e
  `auth/sair`.
- **R2.8** O Admin pode definir uma senha temporária (revoga as sessões e exige troca). Com
  SMTP configurado, há também convite e "esqueci minha senha" por e-mail: link com token de
  uso único, válido por 24 horas (só o hash fica no banco).
- **R2.9** Proteção CSRF: requisições que alteram dados precisam vir de uma origem
  permitida (`Origin`/`Referer` em `ORIGENS_PERMITIDAS`). Webhooks de entrada são isentos,
  porque se autenticam pelo token da URL.
- **R2.10** Foto de perfil: toda pessoa logada troca ou remove a própria foto no Meu perfil.
  A imagem é enviada antes como arquivo `AVATAR` (JPG, PNG, GIF ou WebP, até 5 MB, R11) e
  depois ligada ao perfil (`PUT /usuarios/eu/foto`); só vale um arquivo enviado pela própria
  pessoa (o de outra é 404) e no contexto `AVATAR` (senão 422). A foto fica em
  `/api/v1/arquivos/<id>`, que qualquer usuário logado abre; a anterior enviada pelo CRM é
  removida. Trocar e remover (`DELETE /usuarios/eu/foto`) auditam `usuario.atualizado`. O
  Admin continua podendo pôr um endereço externo (`avatarUrl`) no cadastro do usuário.
- **R2.12** Senhas comuns: a criação, a troca, a redefinição e a senha temporária recusam senhas da lista de
  mais de 250 senhas mais usadas no Brasil e no mundo (sem diferença de maiúsculas e acentos; 400 com
  `campos[].mensagens`, ou 400 `R2.12` nos caminhos que passam pelo serviço). A lista fica em
  `src/auth/senhas-comuns.ts`. "Esqueci minha senha" (R2.8) enfileira o pedido (`auth.redefinicao-de-senha`) e
  responde sempre igual e no mesmo tempo, exista o e-mail ou não; a busca, o token e o envio rodam no trabalho.
- **R2.11** Verificação em duas etapas (TOTP), opcional para todos: cada pessoa ativa no Meu perfil.
  TOTP da RFC 6238 (HMAC-SHA1, 30 s, 6 dígitos, janela ±1), feito com `node:crypto`. O segredo fica
  cifrado (R10.3). **Ativar** (`POST /auth/dois-fatores/ativar`) gera o segredo e devolve a chave (base32)
  e o QR (data URL); só vale depois de **confirmar** com um código (`.../confirmar`), que devolve **10
  códigos de recuperação** (`XXXXX-XXXXX`) uma única vez: o banco guarda só o HMAC deles (chave da
  `CHAVE_CRIPTOGRAFIA`). `.../codigos` gera novos (pede um código do aplicativo; os antigos deixam de valer);
  `.../desativar` pede a senha atual e um código (do aplicativo ou de recuperação). Um passo de 30 s aceito
  não vale de novo (exceto na confirmação da ativação). **Login:** com senha certa e 2FA ativo, `auth/entrar`
  devolve `{ doisFatoresNecessario: true, desafio, expiraEm }` e **nenhuma sessão**; o desafio vale 5 minutos,
  uma vez, e aceita 5 códigos errados. A sessão só nasce em `auth/entrar/dois-fatores` (`{ desafio, codigo }`,
  código do aplicativo ou de recuperação, de uso único). O passo da senha não registra sucesso (não zera as
  falhas): código errado conta como falha de credencial na força bruta (R2.5: 5 falhas bloqueiam o e-mail por
  15 minutos, 429). Com troca obrigatória (R2.7) a sessão nasce restrita à troca; "esqueci a senha" (R2.8)
  não abre sessão, então o login seguinte pede o código. O **Admin** redefine o 2FA de quem perdeu o aparelho
  (`POST /usuarios/:id/dois-fatores/redefinir`, não vale para si mesmo): desliga, apaga os códigos e
  desafios e avisa a pessoa por notificação. Auditoria: `usuario.dois_fatores_ativado`, `_desativado`,
  `_redefinido`, `_codigos_gerados`, `_solicitado`, `_codigo_incorreto`, `_senha_incorreta`,
  `_recuperacao_usada` e o `doisFatores` no `usuario.login`; nunca segredo, código, desafio ou hash.

## 3. Auditoria e logs técnicos

- **R3.1** Toda alteração de dados gera um **evento de auditoria** na mesma transação da
  alteração, com: ator (usuário, ou `SISTEMA`, `WEBHOOK`, `AUTOMACAO`, `IA`), ação no
  formato `entidade.verbo` (ex.: `negocio.movido`), entidade e id, resumo legível em
  português, campos alterados (antes/depois, nunca senhas, tokens ou segredos), IP, user
  agent, id da requisição e data/hora.
  **Ajuste da implementação (2026-10-20):** não geram auditoria item a item os estados
  pessoais e técnicos — marcar notificação como lida, os marcadores do job de lembretes
  (R6.5) e os registros de recebimento, entrega e tentativa dos webhooks (que já são o
  próprio histórico). São auditadas as ações do Admin sobre eles, a desativação
  automática de destino e a limpeza de dados da LGPD.
  **Ajuste da Onda A (2026-10-26):** também não geram auditoria item a item as
  mensagens — as do Atendimento (a conversa é o próprio histórico, com autor, data e
  status de cada mensagem) e as do chat interno (as diretas são privadas, R15.3: a
  mensagem guarda `editadaEm` e `excluidaEm`, e a auditoria registra só quem iniciou a
  conversa direta) —, o envio de um arquivo (R11; a remoção é auditada), a leitura e o
  silenciar do chat, as marcações técnicas do gateway de WhatsApp (envios do dia,
  verificações de número, chaves da sessão) e o "digitando". São auditadas as ações
  sobre conversas (criar, assumir, transferir, resolver, reabrir, alterar, ligar
  negócio, avaliação, encaminhamento no desligamento), filas, respostas rápidas,
  canais e números de WhatsApp (inclusive conexão, queda, pausa e retomada) e a
  estrutura do chat interno (grupos, membros, administradores, arquivamento).
- **R3.2** Também são auditados: login, logout, falha de login, bloqueio por força bruta,
  troca e redefinição de senha, desligamento, reativação e encaminhamentos.
- **R3.3** A auditoria é **somente inclusão**: não há endpoint de edição ou exclusão, e um
  gatilho no banco recusa `UPDATE` e `DELETE` na tabela.
- **R3.4** Admin e C-level consultam a auditoria com filtros (período, usuário, ação,
  entidade, texto) e paginação por cursor.
- **R3.5** A linha do tempo de um contato, empresa ou negócio junta os eventos de auditoria
  ligados a ele e as atividades.
- **R3.6** Logs técnicos: toda requisição HTTP gera um log JSON estruturado (método, rota,
  status, duração, usuário, IP, id da requisição). Erros 5xx, avisos e falhas de jobs são
  gravados também no banco, para consulta pelo Admin, e apagados após 90 dias por um job
  diário.
  **Ajuste da implementação (2026-10-20):** `GET /api/saude` respondendo 200 fica fora
  do log HTTP — o healthcheck do Docker o chama a cada 10 segundos e seria quase todo o
  volume; uma resposta 503 é registrada.
- **R3.7** Toda resposta traz `X-Request-Id`, recebido do cliente ou gerado na hora.

## 4. Contatos e empresas

- **R4.1** Contato precisa de nome e de pelo menos um meio de contato (e-mail ou telefone).
  E-mail em minúsculas. Telefone normalizado para E.164 só com dígitos: números brasileiros
  com 10 ou 11 dígitos ganham o `55`, e o DDD é validado.
  **Ajuste da Onda A (2026-10-26):** um **identificador de canal** também conta como
  meio de contato (R12.2): quem escreve pelo Instagram, pelo Messenger ou pelo chat do
  site pode não ter e-mail nem telefone. O banco confere no fim da transação (gatilho
  adiável) que todo contato não excluído tem e-mail, telefone ou identificador.
- **R4.2** **Deduplicação:** toda criação (manual, webhook, importação, passagem) procura
  antes um contato ativo com o mesmo e-mail ou o mesmo telefone normalizado. Se achar, não
  cria outro: completa os campos vazios (sem sobrescrever os preenchidos), atualiza a
  "última origem" e registra `contato.reconvertido`. Índices únicos parciais no banco
  garantem isso mesmo sob concorrência.
- **R4.3** A origem tem duas partes: a **primeira** (imutável) e a **última** (muda a cada
  reconversão), cada uma com tipo, detalhe (ex.: nome do webhook) e UTM (`source`,
  `medium`, `campaign`, `term`, `content`).
- **R4.4** Empresa precisa de nome. O CNPJ é opcional, mas se vier é validado pelos dígitos
  verificadores e é único.
- **R4.5** Contato e empresa têm um responsável (usuário ativo); o padrão é quem criou ou o
  responsável do negócio que os originou.
- **R4.6** LGPD: contato com `optOutMarketing` não recebe disparos nem automações de
  marketing; o consentimento guarda origem e data. A exclusão é lógica, com anonimização dos
  dados pessoais, só pelo Admin, e auditada. A anonimização também apaga os identificadores de
  canal, encerra as conversas abertas, troca o texto das mensagens por `[removido — LGPD]`,
  desvincula os arquivos (o conteúdo sai do bucket por job) e limpa visitantes do chat, envios
  da régua e linhas de importação do contato. `GET /contatos/:id/dados-pessoais` (só Admin,
  auditado) entrega em JSON os dados do titular (direito de acesso e portabilidade), inclusive o que
  o SDR com IA guarda dele: qualificação, valores descobertos, decisões e sugestões (R31.9), e os recebimentos
  de webhook dele (`recebimentosDeWebhook`: corpo, cabeçalhos guardados, IP, integração e o lead do Facebook, R32).
- **R4.7** Etiquetas livres, normalizadas (aparadas, sem duplicatas); campos personalizados
  em JSON.

## 5. Funis, etapas e negócios

- **R5.1** Cada setor tem um **funil-base**, que não pode ser excluído (só arquivado):
  Marketing, Comercial e Customer Success vêm da configuração inicial; o de um setor criado
  nasce com ele (R1.7). Admin e C-level configuram todos os funis; o líder configura os do
  seu setor (criar, renomear e reordenar etapas, criar funis extras, visibilidade e acessos
  extras, arquivar). Acessos extras (R5.11) **nunca** dão o poder de configurar. Funil novo
  só num setor ativo (R1.9).
- **R5.2** Etapa tem nome, ordem, tipo (`ABERTA`, `GANHO` ou `PERDIDO`), prazo-alvo em dias
  (para sinalizar negócio parado) e probabilidade opcional. Todo funil tem ao menos uma etapa
  aberta, exatamente uma de ganho e exatamente uma de perda. Etapa com negócios não pode ser
  excluída.

  Etapas iniciais:

  | Funil | Etapas (prazo-alvo) | Ganho | Perda |
  | --- | --- | --- | --- |
  | Marketing | Novo lead (2d) → Em contato (5d) → Nutrição (15d) | Qualificado (MQL) | Descartado |
  | Comercial | Novo (1d) → Qualificação (5d) → Apresentação (7d) → Proposta (7d) → Negociação (10d) | Ganho | Perdido |
  | Customer Success | Boas-vindas (2d) → Onboarding (15d) → Implantação (30d) → Acompanhamento → Renovação (30d) | Renovado | Cancelado (churn) |

- **R5.3** Negócio: título (padrão: nome do contato ou da empresa), contato obrigatório,
  empresa opcional, funil e etapa, responsável, valor em reais (≥ 0, 2 casas), valor
  recorrente mensal opcional, previsão de fechamento, motivo de perda, data de ganho ou de
  perda, desde quando está na etapa, posição no kanban. O **status** (`ABERTO`, `GANHO`,
  `PERDIDO`) deriva do tipo da etapa.
- **R5.4** Toda movimentação grava o histórico (de onde, para onde, quem, quando e quanto
  tempo ficou na etapa anterior), gera auditoria e evento. Não se move um negócio para etapa
  de outro funil: isso é papel das passagens (R5.7).
- **R5.5** Entrar numa etapa de perda exige motivo. Ganhar registra a data de ganho.
  Reabrir um negócio ganho ou perdido é permitido só a líder do setor dono do funil, C-level
  e Admin (o nível `CONFIGURAR`, R5.12) — o mesmo vale para excluir negócio.
- **R5.6** Um contato não tem dois negócios **abertos** no mesmo funil vindos de
  automação: se o webhook ou a passagem encontrar um aberto, registra a reconversão nele em
  vez de criar outro. A criação manual é livre.
  **Ajuste da implementação (2026-10-20):** a busca considera qualquer negócio aberto do
  contato no funil, inclusive os criados à mão (usa o mais antigo).
- **R5.7** **Passagens entre funis** (configuráveis pelo Admin), executadas **na mesma
  transação** da movimentação que as dispara:

  | Passagem | Gatilho | Resultado |
  | --- | --- | --- |
  | Marketing → Comercial | negócio de Marketing entra em "Qualificado (MQL)" | cria negócio no Comercial, etapa "Novo", distribuído por rodízio entre o Comercial |
  | Comercial → CS | negócio do Comercial é **ganho** | cria negócio no CS, etapa "Boas-vindas", distribuído por rodízio entre o CS, levando valor e valor recorrente |

  O negócio criado guarda o vínculo com o de origem, herda contato, empresa, valores e
  origem/UTM. Cada passagem roda **uma única vez** por negócio de origem; se ele for reaberto
  e ganho de novo, nada é duplicado. O responsável recebe notificação.
  **Ajuste da implementação (2026-10-20):** a passagem também dispara quando o negócio
  já é criado (à mão ou por webhook) direto na etapa-gatilho, ou reaberto nela; usa o
  mesmo contato do negócio de origem (sem contar nova reconversão) e roda como ator
  `AUTOMACAO`. Passagens encadeadas vão até 5 níveis, sem repetir a mesma passagem.
- **R5.8** **Distribuição por rodízio:** por setor (uma regra por setor; a de um setor
  criado nasce com ele, R1.7), entre os membros ativos do setor (o líder entra só se a
  regra do setor disser), em ordem estável e com ponteiro salvo, sob trava no banco para
  não repetir em concorrência. Sem membros disponíveis, vai para o líder do setor; sem
  líder, para um C-level.
  **Ajuste (2026-10-22):** o rodízio só inclui quem **já ativou o acesso** — concluiu o
  primeiro login (com a troca da senha temporária) ou definiu a senha do convite. Quem
  ainda não ativou (convite pendente, ou senha temporária ainda não trocada) fica fora da
  fila, mesmo se incluído à mão, e entra sozinho quando ativar; a configuração do rodízio
  lista essas pessoas à parte, com o motivo. O banco marca a ativação
  (`usuarios.acesso_ativado_em`) na primeira vez em que a pessoa fica com senha própria e
  não a desfaz: uma senha temporária definida depois pelo Admin (R2.8) não tira ninguém do
  rodízio.
- **R5.9** **Quem vê um funil (reescrita em 10/11/2026):** cada funil tem a **visibilidade**
  `SETOR` (padrão; todo funil existente ficou assim) ou `RESTRITA`.
  - `SETOR`: o setor dono inteiro — o líder vê todos os negócios; o membro, os seus e os
    ainda sem responsável (que ele pode assumir).
  - `RESTRITA`: do setor dono, **só os líderes**; membros e pessoas de outros setores só com
    acesso na lista do próprio funil (R5.11).
  - Admin e C-level veem e configuram todos os funis.
  - O que a pessoa faz num funil é o seu **nível efetivo** (R5.12): o **maior** entre o papel
    no setor dono (líder → `CONFIGURAR`; membro → `MEMBRO`, só no `SETOR`), os acessos do
    funil e os acessos do setor dono (estes não valem no `RESTRITA`), pela pessoa e pelo setor
    dela. Sem nível, a pessoa não vê o funil nem nada dele.
  - **Nenhuma consulta devolve negócio de funil que a pessoa não vê** (nem pelo id, que dá
    404): lista de funis, quadro, métricas, lista e busca de negócios, negócios do contato e
    da empresa, detalhe (a jornada só diz que existe um negócio ligado e de que setor),
    movimentações, linhas do tempo (os eventos ligados a negócio que ela não vê somem e a
    atividade perde o vínculo), atividades (o resumo do negócio some; o filtro por negócio e
    o vínculo novo exigem vê-lo), detalhe e lista de conversas (o negócio ligado some, e o
    `negocioId` vem nulo), citação no chat interno (R15.6), prévia de modelo com negócio,
    públicos de disparos e automações (R5.14), o passo "Criar negócio" do chatbot (R18), a
    importação (R16.12, R16.15, R16.16: funil que não vê é como inexistente), o Financeiro
    (notificação de sugestão de contrato, negócios sem contrato e sugestão — R22.6) e o filtro
    de funil do BI (404, R20.2). O BI segue a R20.2.
- **R5.10** Métricas base, calculadas do histórico: conversão entre etapas, tempo médio
  por etapa, ciclo médio (criação → ganho) e negócios parados (tempo na etapa maior que o
  prazo-alvo).
- **R5.11** **Acessos extras:** duas listas, cada linha com **um alvo** — um setor inteiro
  **ou** uma pessoa — e um nível (`VER` "Só ver", `MEMBRO` "Como membro", `GESTOR` "Ver e
  editar todos"); cada alvo uma vez por lista.
  - **Do funil** (`PUT /funis/:id/acessos`, por quem configura o funil, R5.1): vale também no
    `RESTRITA` — é o único jeito de um membro do setor dono ver um funil restrito.
  - **Do setor** (`PUT /setores/:chave/acessos`, por Admin, C-level e os líderes do setor):
    vale para todos os funis do setor, **menos os `RESTRITA`**.
  - A lista enviada substitui a atual. O setor dono não é alvo; setor e pessoa precisam
    existir; um alvo **novo** precisa estar ativo (setor ativo, pessoa não desligada) — os que
    já estavam podem continuar na lista. Acesso dado a um setor desativado **não conta**. Erros:
    linha sem alvo, com os dois ou repetida → 400; os demais → 422 (`R5.11`). Toda troca é
    auditada (`funil.acessos_alterados`, `setor.acessos_alterados`) com a lista antes e depois;
    a visibilidade entra na auditoria do funil (`funil.criado`, `funil.atualizado`).
  - A lista volta em ordem estável: por data de criação e, entre as gravadas juntas, os
    setores antes das pessoas, por nome.
  - **Escolher a pessoa:** `GET /usuarios/opcoes?busca=&area=&limite=` (Admin, C-level e
    líderes; membro 403) acha qualquer pessoa **ativa**, de qualquer setor, só com o resumo
    (`id`, nome, foto, papel e rótulo, setor) — sem e-mail, telefone nem dados de equipe. A
    lista de usuários (`GET /usuarios`) continua presa à R1.5.
  - Desligar alguém não apaga as linhas dele nas listas; **reativar traz de volta** os acessos
    extras antigos (quem configura o funil ou o setor tira, se não valerem mais).
- **R5.12** **Níveis:**
  - **Ver e agir são separados (ajuste de 2026-11-10):** a pessoa **vê todos** os negócios do
    funil se tiver, por qualquer caminho (direto, pelo setor dela ou pelo papel), `VER`,
    `GESTOR` ou `CONFIGURAR`; senão, só os seus e os sem responsável. As **ações** seguem o
    maior nível: um membro do setor dono com acesso `VER` no funil-base vê os negócios dos
    colegas, mas continua editando e movendo só os seus e os sem responsável (403 `R5.12` nos
    demais). `GET /funis` devolve o `nivel` (o de ação) e `veTodos`.
  - `VER`: vê todos os negócios do funil, só leitura — não cria, não edita, não move, não
    assume, não ganha nem perde (403 `R5.12`).
  - `MEMBRO`: como membro do setor dono — vê os seus e os sem responsável; assume, cria,
    edita (inclusive o responsável) e move os que vê.
  - `GESTOR`: vê, cria, edita e move todos os negócios do funil e troca o responsável.
  - `CONFIGURAR` (líder do setor dono, C-level e Admin): o de `GESTOR` e ainda configura o
    funil (R5.1), reabre (R5.5) e exclui negócios.
  - `GET /funis` devolve, de cada funil, `area`, `nomeSetor`, `visibilidade`, o `nivel` de
    quem consulta e `veTodos` — inclusive os funis de outros setores que a pessoa vê por
    acesso.
- **R5.13** **Responsável de negócio** (criação, edição, assumir, importação, webhooks,
  passagens e automações): uma pessoa **ativa** com nível `MEMBRO` ou mais no funil — do setor
  dono (no `RESTRITA`, os líderes e quem está na lista do funil), com acesso `MEMBRO`/`GESTOR`
  (direto ou pelo setor dela), C-level ou Admin. `VER` não é responsável. Senão 422 (`R5.13`).
  O **rodízio** (R5.8) continua só com as pessoas do setor dono; num funil `RESTRITA`, só
  entram as que atuam nele (sem ninguém, vai para o líder do setor). O **ponteiro** do rodízio
  é um só por setor: a distribuição num funil `RESTRITA` avança o mesmo ponteiro dos funis
  `SETOR` do setor. Responsável fixo
  (webhook, passagem, importação) que não atua mais no funil cai no líder do setor. Na
  reconversão, o responsável que perdeu o acesso ao funil não é notificado. No
  desligamento, o negócio de um funil em que o destinatário não atua vai para o líder do
  setor dono (ajuste da R7.3).
- **R5.14** **Públicos e automações:** quem não é Admin nem C-level só usa, num segmento
  (prévia, campanha, prévia do público) ou numa automação (gatilho, condições e passos),
  funis e etapas de funis que vê (segmento → 400 `R5.9`; automação → 422 `R5.9`); as
  condições de negócio do segmento contam só os funis que a pessoa vê. **Ajuste
  (2026-11-10):** a prévia do público conta os funis de quem a monta; a **revisão** e o
  **envio** de uma campanha, e as automações (recorrência, filtro de entrada, saída "saiu do
  segmento" e o passo de condição), contam os funis que **quem criou** a campanha ou a
  automação vê **na hora** (o acesso atual dele, não o do momento da criação). Quem criou
  e foi desligado (ou registro sem autor): nenhum negócio de funil `RESTRITA` conta.
- **R5.15** **Responsável pelo cartão (quadro):** no cartão do kanban, o avatar e o nome do
  responsável (ou "Sem responsável") são um botão que abre um seletor com busca, com as
  mesmas opções e regras do campo "Responsável" do detalhe: só quem pode ser responsável no
  funil (`MEMBRO` ou mais, R5.13) e "Sem responsável". Quem pode trocar segue o
  `PATCH /negocios/:id` (R5.12): `GESTOR` e `CONFIGURAR` em qualquer negócio, `MEMBRO` nos
  que age (os seus e os sem responsável); `VER`, e o membro no negócio de outra pessoa, veem
  só o texto. Troca otimista: volta, com aviso, se a API recusar. Sem rota nova; os outros
  quadros abertos recebem a troca pelo evento `negocio.atualizado`.
- **R5.16** **Ações em massa:** `POST /negocios/em-massa` `{negocioIds (1 a 500, sem
  repetidos), acao, dados}` → `200 {total, sucesso, falhas[{negocioId, titulo|null,
  statusCode, regra|null, mensagem}]}`. Ações: `MOVER` (`dados.etapaId`; etapa de perda exige
  `dados.motivoPerda`, 400 antes de tudo), `RESPONSAVEL` (`dados.responsavelId` ou `null`),
  `GANHAR` (etapa de ganho do funil de cada negócio), `PERDER` (`dados.motivoPerda`),
  `ETIQUETAR` e `DESETIQUETAR` (`dados.etiquetas`, nas etiquetas **do contato**, pelas regras
  de edição de contato, R4), `ATIVIDADE` (`dados {tipo, titulo, vencimento?, descricao?}`,
  tipos TAREFA, LIGACAO, EMAIL, WHATSAPP e NOTA, uma por negócio, para o responsável dele ou,
  sem responsável, para quem pede; exige poder agir no negócio, R5.12) e `EXCLUIR` (só
  `CONFIGURAR`, R5.12). Cada negócio passa pelos serviços de domínio existentes (mesmas
  regras, auditoria, eventos, automações e tempo real), cada um na sua transação: o sucesso é
  **parcial** e o que falha volta em `falhas` com o `statusCode` e a `regra` que a chamada
  individual daria. Negócio que a pessoa não vê, ou que não existe, entra em `falhas` como
  404 "Negócio não encontrado." e `titulo: null` (sem revelar). Corpo inválido (lista vazia,
  repetidos, mais de 500, ação desconhecida, `dados` faltando) é 400 e não toca em nada. No
  fim, uma auditoria-resumo `negocio.acao_em_massa` `{acao, total, sucesso, falhas}`, além das
  de cada negócio. No quadro: botão "Selecionar" (ou Ctrl/Cmd+clique no cartão), caixa em cada
  cartão e "Selecionar todos desta etapa" (os carregados), barra no rodapé com Mover para
  etapa, Trocar responsável, Ganho, Perdido (pede o motivo), Etiquetas, Criar atividade e
  Excluir (só quem configura o funil); o resultado mostra "N de M negócios atualizados" e a
  lista das falhas (título e motivo). Esc ou "Cancelar" sai e limpa; a seleção vale só no
  funil aberto.

## 6. Atividades

- **R6.1** Tipos: tarefa, ligação, reunião, e-mail, WhatsApp e nota. Título obrigatório;
  reunião tem início e fim; as demais podem ter vencimento. Podem se ligar a contato,
  empresa e/ou negócio.
- **R6.2** Responsável é um usuário ativo (padrão: quem criou). Status `PENDENTE`,
  `CONCLUIDA` ou `CANCELADA`; concluir grava quando e quem concluiu. Nota já nasce concluída
  e só aparece na linha do tempo.
- **R6.3** "Atrasada" é a pendente com vencimento no passado (calculado, não gravado).
- **R6.4** Veem a atividade: responsável, criador, líder da área do responsável, C-level e
  Admin.
  **Ajuste da implementação (2026-10-20):** "líder da área do responsável" é o líder
  **direto** do responsável (a "equipe" da matriz §12): com dois líderes na mesma área,
  um não vê a equipe do outro. Quem vê a atividade também a altera, conclui, cancela e
  reabre.
- **R6.5** Lembrete: um job a cada 15 minutos notifica o responsável 1 hora antes do
  vencimento e, depois, uma vez quando a atividade atrasa.
- **R6.6** Resultado da reunião. A `REUNIAO` tem `resultadoReuniao` (`COMPARECEU`,
  `NAO_COMPARECEU` ou `REMARCADA`; nulo = sem resultado) e `remarcadaDeId` (a reunião de
  origem, quando nasceu de uma remarcação).
  - `POST /atividades/:id/concluir` aceita `{resultadoReuniao, novaData?}`. Reunião concluída
    **por uma pessoa** exige o resultado (400 no campo `resultadoReuniao`); o campo é
    recusado (400) nos outros tipos. `REMARCADA` exige `novaData` futura e cria, na mesma
    transação, uma nova reunião pendente (mesmo título, descrição, responsável, contato,
    empresa, negócio e duração) com `remarcadaDeId`. `novaData` só vale com `REMARCADA`.
    Concluir pelo código (jobs, ligações) não passa pelo corpo e deixa o resultado nulo.
  - Criar a reunião **já concluída** (`POST /atividades` com `concluida: true`) também exige
    `resultadoReuniao` (400 no campo; `novaData` com `REMARCADA`); `resultadoReuniao` e `novaData`
    são recusados (400) quando a atividade não é uma reunião concluída. Trocar o tipo de uma
    reunião concluída (`PATCH`) apaga o resultado; transformar uma atividade concluída em
    reunião exige `resultadoReuniao` (400).
  - Correção: `PATCH /atividades/:id` com `{resultadoReuniao}` numa reunião **concluída**
    (auditado em `atividade.atualizada`); `REMARCADA` exige `novaData`. Uma reunião tem **no
    máximo uma remarcação** (achada por `remarcadaDeId`): corrigir para `REMARCADA` de novo
    (também `REMARCADA` → `REMARCADA` com outra data, ou reabrir e concluir como `REMARCADA`)
    **move a reunião remarcada pendente** para a nova data, mantendo a duração; se ela já foi
    concluída ou cancelada, a correção é recusada (409) pedindo para remarcar a mais recente.
    Reabrir apaga o resultado; a reunião remarcada já criada continua.
  - DTO: `resultadoReuniao`, `remarcadaDeId` e o calculado `aguardandoResultado` (reunião
    `PENDENTE` com o **início** no passado; `atrasada` segue pelo fim). Filtros em
    `GET /atividades`: `resultadoReuniao` (lista; aceita `SEM_RESULTADO`) e
    `aguardandoResultado=true|false`. O evento e a auditoria `atividade.concluida` levam o
    resultado (`resultadoReuniao`, `remarcadaDeId` em `dados`).
- **R6.7** Primeira interação do negócio (lead atendido). O negócio guarda
  `primeiraInteracaoEm`, `primeiraInteracaoTipo` (`LIGACAO`, `MENSAGEM`, `EMAIL` ou
  `ATIVIDADE`) e `primeiraInteracaoPorId`, gravados **uma única vez**: a primeira ação **de
  uma pessoa** com o contato do negócio depois da criação do negócio. Bot, chatbot,
  automação, disparo, SDR com IA e sistema não contam. Conta:
  - ligação (WhatsApp ou 3C+, feita ou recebida) que uma pessoa **atendeu/conectou**: conta
    quando a ligação passa a EM_ANDAMENTO (ou, no histórico do 3C+, quando houve fala). Discar
    não conta; tampouco a que não foi atendida, falhou ou foi cancelada;
  - mensagem enviada por uma pessoa numa conversa do contato (`EMAIL` no canal de e-mail,
    `MENSAGEM` nos demais; nota interna não conta);
  - atividade concluída por uma pessoa (ou criada já concluída) ligada ao contato ou ao
    negócio, menos `NOTA`. A **reunião** só conta se o contato apareceu: concluída com
    `NAO_COMPARECEU` ou `REMARCADA` não conta; `COMPARECEU` conta. O preenchimento retroativo
    da migration não aplica essa distinção (fica como está).
  - O ponto único de registro é `registrarPrimeiraInteracao(tx, {contatoId, tipo,
    usuarioId, quando?})` (`src/funis/primeira-interacao.ts`), chamado na transação da
    ação. Vale para todos os negócios **abertos** do contato criados antes da ação e ainda
    sem primeira interação; idempotente. A T4 (3C+) o usa nas ligações.
  - A migration preenche o histórico: para cada negócio não excluído, a primeira ação
    humana existente (atividade concluída, mensagem de saída com autor, ligação feita ou
    atendida) em ou depois da criação do negócio.
  - DTO do negócio: `primeiraInteracao: {em, tipo, por: {id, nome, avatarUrl}|null} | null`;
    filtro `atendido=true|false` em `GET /negocios` (e no quadro). Tela: "Primeiro
    atendimento" na ficha do detalhe; "Ainda não atendido" quando nulo.
- **R6.8** Agenda dos times (G12). `GET /atividades/agenda?de&ate&usuarioIds&setorId&tipos`
  devolve `{usuarios, itens}`. Entram atividades `PENDENTE` e `CONCLUIDA` com horário no
  período (`ate` exclusivo; no máximo 42 dias, senão 400): a reunião ocupa início–fim; as
  demais, um bloco de 30 min a partir do vencimento. Canceladas, notas e atividades sem
  horário ficam de fora. Filtros: pessoas (`usuarioIds`, repetido ou separado por vírgula),
  setor (`setorId`) e `tipos`.
- **R6.9** Quem aparece e o que se vê. As **pessoas** seguem a R1.5 (membro: só ele; líder: ele
  e os liderados diretos; C-level e Admin: todos), só ativas; as **atividades**, a R6.4. Conflito:
  criar ou mudar o horário/responsável de uma **reunião** devolve, junto com o resultado,
  `conflitos: [{id, titulo, inicioEm, fimEm}]` — as outras reuniões **pendentes** do responsável
  que se sobrepõem (encostar não conta; a própria é ignorada). É aviso, nunca bloqueio. A
  pré-checagem é `GET /atividades/conflitos?responsavelId&inicioEm&fimEm&ignorarId`; a reunião
  que quem pede não pode ver (R6.4) aparece com o título "Horário ocupado".
- **R6.10** Horário de trabalho. `Usuario.horarioDeTrabalho` (JSON, opcional) no formato da janela
  do follow-up do SDR (`{fusoHorario, dias:{"1":[{inicio,fim}]}}`, mesma validação); nulo = padrão
  seg–sex 08:00–18:00, America/Sao_Paulo. `PATCH /usuarios/:id/horario-de-trabalho` (`null`
  volta ao padrão): a própria pessoa ou o Admin (outros: 403), auditado em `usuario.atualizado`.
  O valor em vigor sai em `GET /auth/eu`, nos usuários e na agenda.
- **R6.11** Agenda do Google (G11). Cada pessoa conecta a **própria** agenda do Google (OAuth 2.0 do
  usuário, Workspace ou Gmail; nada de conta de serviço) com o app cadastrado pelo Admin em Configurações ›
  Apps de login (provedor `GOOGLE`: Client ID `…apps.googleusercontent.com` e segredo cifrado; endereço de
  retorno `…/api/v1/publico/agenda-google/oauth/retorno`). Escopos `openid email profile` +
  `https://www.googleapis.com/auth/calendar.events`, `access_type=offline`, `prompt=consent`. Rotas da própria
  sessão: `GET /agenda-google/conexao`, `POST /agenda-google/conexao/iniciar` (422 sem app), `DELETE
/agenda-google/conexao` (revoga no Google e apaga; os eventos ficam na agenda); `GET
/agenda-google/usuarios-conectados`; Admin: `GET /agenda-google/conexoes`. O retorno segue a R32.23 (state
  assinado, de uso único, 10 min, `/retorno-login?app=google&resultado=…`); sem o escopo da agenda (consentimento
  granular) → `motivo=escopo_negado` e não conecta. O retorno só vale no navegador da **mesma pessoa logada**
  que pediu (cookie de sessão; senão `motivo=sessao_diferente`, nada gravado). Reconectar com **outra conta
  Google** não reaproveita o acesso antigo: os eventos do CRM saem da conta antiga, o acesso antigo é revogado e
  as reuniões vão para a nova. No desligamento (R7.2), depois que as reuniões encaminhadas saem da agenda, a
  conexão é revogada e apagada (job `agenda-google.encerrar-conexao`); gente inativa não aparece nas listas,
  nos ocupados nem na saúde. Refresh e acesso cifrados (R10.3); o acesso é renovado
  sozinho. O Google recusar a renovação (`invalid_grant`), o app sumir ou trocar de ID (com `confirmarTroca`) →
  estado `RECONECTAR`, motivo em `ultimoErro`, notificação `agenda_google.reconectar` à pessoa e auditoria (ator
  sistema). A troca de ID revoga os tokens antigos no Google. Só agendas `CONECTADA` de gente ativa contam como
  uso do app (R32.22): com só `RECONECTAR`, o Admin pode remover o app.
- **R6.12** Reunião → evento. A reunião (`REUNIAO` com início e fim) cujo responsável tem a agenda `CONECTADA`
  vira evento na agenda principal dele: título, descrição (contato, negócio, responsável, link do CRM e a
  descrição da atividade), início/fim no fuso do horário de trabalho do responsável (R6.10),
  `extendedProperties.private.crmAtividadeId` e id próprio (`<id da atividade sem hífens>v<versão>`: o insert
  repetido não duplica). Campos da atividade: `gerarMeet` (padrão sim: `conferenceData.createRequest`
  `hangoutsMeet`, `requestId` = id + versão) e `convidarContato` (padrão não: convida o e-mail do contato com
  `sendUpdates=all`; sem e-mail, ignorado). O convidado fica guardado: desmarcar o convite ou trocar o contato
  tira só ele (com aviso) e preserva os convidados que a pessoa pôs no Google; cancelar com convidado avisa
  (`sendUpdates=all`). Mudar nome/e-mail do contato, anonimizá-lo (R4.6) ou mudar o título do negócio
  re-sincroniza as reuniões que estão no Google. A resposta traz `meetLink`, `googleEventoLink` e `sincronizacao
{estado: PENDENTE|OK|ERRO, erro, em}` (nula quando nada vai ao Google). Tudo por fila
  (`agenda-google.sincronizar-reuniao`, um job por atividade, que lê o estado atual): criar, editar (patch só
  quando o conteúdo muda), trocar o responsável (apaga da agenda antiga e cria na nova; também no
  desligamento, R7.3), cancelar ou deixar de ser reunião (apaga; reabrir cria de novo), concluir (o evento
  fica). Falha passageira (429, 5xx, rede) tenta de novo com espera (até 5 vezes; `PENDENTE` com o erro);
  recusa vira `ERRO`; agenda do responsável em `RECONECTAR` → `ERRO` até reconectar (ao conectar, as reuniões
  pendentes futuras da pessoa vão para a agenda). Salvar a atividade nunca falha por causa do Google.
  `POST /atividades/:id/google/sincronizar` tenta de novo (422 se não é reunião ou se o responsável não tem
  agenda). O Meet em criação (`pending`) é conferido de novo a cada 5 s (até 6 vezes), e editar nesse meio-tempo não
  pede outro. Evento apagado na agenda pela pessoa (volta `cancelled`) é restaurado na próxima alteração
  (`status: confirmed`). A falha de um job antigo não sobrescreve o resultado de um mais novo.
- **R6.13** Google → CRM: só **horários ocupados**. Os eventos da agenda principal das pessoas conectadas
  (`events.list`, `singleEvents`; o escopo `calendar.events` não dá `freeBusy`) entram em `GET
/atividades/agenda` como `ocupados: [{tipo: 'OCUPADO_GOOGLE', usuarioId, inicioEm, fimEm, diaInteiro,
titulo}]` — `titulo` só para o dono da agenda — e nos conflitos (R6.9) como `{tipo: 'OCUPADO_GOOGLE', id:
'google:…', titulo: 'Ocupado (Google)'}` (o dono vê o título). Não entram: cancelados, criados pelo CRM,
  "Disponível" (`transparent`), recusados pela pessoa, local de trabalho e aniversários; dia inteiro ocupa (do
  início ao fim do dia no fuso da pessoa), salvo se "Disponível" — sem `transparency` vale `opaque`. Cache de 5 minutos por pessoa e período. Google fora
  do ar: a agenda e os conflitos saem sem os ocupados dela, com `googleIndisponivel: true`. Na pré-checagem de
  conflito, o Google só é consultado para responsável ativo que quem pede vê e período de até 42 dias (mais:
  400). Eventos do Google
  não viram atividades.
- **R6.14** Onde o Meet aparece: `meetLink` nas respostas de atividade, nos itens da agenda (R6.8) e na linha do
  tempo (R3.5). Não há variável de reunião nos modelos de mensagem (as variáveis são de conversa, R12).
- **R6.15** Saúde do sistema (R27): `painel.google {appConfigurado, conectados, reconectar,
errosDeSincronizacao, ultimosErros}` e o alerta (aviso) `google_reconectar` enquanto alguém precisa reconectar.

## 7. Desligamento e encaminhamento

Regra central pedida pelo negócio: **quem é desligado perde o acesso, e o que estava com
ele vai para o líder; se for um líder, vai para o C-level responsável.**

- **R7.1** Só o Admin desliga. Antes de confirmar, a API mostra uma prévia: quem vai
  receber e quanto (atividades pendentes, negócios abertos, contatos, empresas, liderados)
  e, desde 10/11/2026, a divisão dos negócios abertos por destinatário (`divisaoDosNegocios`,
  ajuste da R7.3).
- **R7.2** Destinatário:
  - membro → o líder dele;
  - líder → o C-level responsável (o líder dele);
  - se o destinatário calculado estiver inativo, sobe na cadeia; se a cadeia acabar, vai
    para um C-level ativo;
  - C-level desligado → outro C-level ativo, escolhido pelo Admin no pedido;
  - Admin desligado → o Admin que executa.

  **Ajuste da implementação (2026-10-20):** sem nenhum C-level ativo no fim da cadeia,
  os itens vão para o Admin que executa (o desligamento, que corta o acesso, nunca fica
  bloqueado); um C-level não é desligado se não houver outro C-level ativo para
  receber; se o destinatário informado no pedido não for mais o calculado (a situação
  mudou desde a prévia), a resposta é 409.
- **R7.3** Numa única transação: marca o usuário como desligado, revoga todas as sessões,
  transfere atividades **pendentes**, negócios **abertos**, contatos e empresas de que era
  responsável, e tira o usuário dos rodízios. Atividades transferidas guardam de quem vieram
  e quando. Se era líder, os liderados passam a responder ao destinatário até o Admin
  definir um novo líder, e o Admin recebe o alerta "equipe sem líder".
  **Ajuste da implementação (2026-10-20):** também passa ao destinatário o papel de
  responsável fixo em webhooks de entrada e passagens; cada item encaminhado ganha o
  próprio evento de auditoria (aparece na linha do tempo dele), além do
  `usuario.desligado` com as contagens.
  **Ajuste dos setores (2026-11-10, R5.13):** cada negócio aberto vai para o destinatário
  só se ele pode ser responsável naquele funil; senão, para o **líder ativo do setor dono
  do funil**; sem líder ativo, segue a cadeia da R7.2 — um C-level ativo e, no fim, o Admin
  que executa (o desligamento nunca fica bloqueado). Ex.: um membro do Comercial com acesso
  `MEMBRO` a um funil do CS é desligado → os negócios do Comercial vão para o líder dele e os
  do funil do CS, para o líder do CS. A prévia (R7.1) e a resposta mostram a divisão; cada
  pessoa que recebe negócios é notificada só do que recebeu; a auditoria de cada negócio
  desviado leva `motivoDaParte` e `regra: R5.13`. Negócio que chegar ao desligado depois da
  divisão (outra transação, entre a prévia interna e a gravação) passa pela **mesma divisão**
  (varredura final), e a resposta junta as partes por pessoa.
  **Ajuste da Onda A (2026-10-26):** logo depois do desligamento (pela outbox), as
  conversas do Atendimento em aberto com a pessoa vão para o mesmo destinatário
  (R12.17) e ela sai dos canais padrão e dos grupos do chat interno (R15.1, R15.2);
  inativa, já não entra na distribuição das filas (R12.4). Os sockets dela caem na hora
  (R2.4).
- **R7.4** O destinatário é notificado ("Você recebeu 12 atividades e 3 negócios de
  Pedro"), a auditoria guarda as contagens e o evento `usuario.desligado` vai para os
  webhooks de saída.
- **R7.5** Reativar exige definir um líder válido e **não** devolve o que foi encaminhado.
  Os acessos extras a funis e setores (R5.11) dados à pessoa **voltam a valer** (o
  desligamento não apaga as linhas; quem configura tira as que não servem mais).
- **R7.6** Desligar quem já está desligado devolve conflito (HTTP 409).

## 8. Webhooks de entrada (captação)

- **R8.1** O Admin cria pontos de entrada com: nome, funil e etapa de entrada (padrão:
  Marketing / Novo lead), distribuição (`RODIZIO`, `RESPONSAVEL_FIXO` ou `LIDER_DA_AREA`),
  mapeamento de campos (caminho no JSON → campo do contato/negócio: nome, e-mail, telefone,
  empresa, cargo, valor, UTMs, etiquetas, campos personalizados), etiquetas fixas e segredo
  HMAC opcional. Há modelos de mapeamento prontos: **Genérico** (`name`, `email`, `phone`,
  `utm_*`) e **Disparos BRL** — o formato que o sistema de disparos atual envia ao Clint
  (`name`, `email`, `phone`, `whatsapp`, `faturamento`, `campanha`, `origem` e as colunas
  `planilha_*`, que viram campos personalizados) —, para que ele possa mandar leads ao CRM
  já durante a transição.
- **R8.2** O endereço é `POST /api/v1/webhooks/entrada/{token}`, com um token aleatório de
  32 bytes. O banco guarda só o hash; o endereço completo é mostrado ao criar e ao
  regenerar. Aceita JSON e `application/x-www-form-urlencoded`, até 256 KB.
- **R8.3** Com segredo configurado, exige `X-Assinatura: sha256=<hex>`, o HMAC-SHA256 do
  corpo bruto. Assinatura inválida devolve 401 e o recebimento fica registrado como erro.
- **R8.4** A resposta é imediata (`202` com o id do recebimento); o processamento vai para
  a fila, com até 3 tentativas.
- **R8.5** Processamento: aplica o mapeamento → valida (nome e e-mail ou telefone) →
  deduplica o contato (R4.2) → cria o negócio ou registra reconversão (R5.6) → distribui
  (R5.8) → audita com ator `WEBHOOK` → notifica o responsável → publica os eventos.
- **R8.6** Cada recebimento fica guardado (corpo, status `RECEBIDO`/`PROCESSADO`/`IGNORADO`/
  `ERRO`, mensagem e o que foi criado) e o Admin pode reprocessá-lo. Retenção de 90 dias.
- **R8.7** Token inexistente devolve 404; ponto desativado, 410; mais de 60 chamadas por
  minuto no mesmo ponto, 429.
  **Ajuste da implementação (2026-10-20):** ponto excluído responde 404 (como token
  inexistente); a janela de 60 s conta todo recebimento gravado, inclusive os com erro.
- **R8.8** Cargo sem regra no mapeamento: quando nenhuma regra do mapeamento leva ao
  `cargo`, o recebimento procura o cargo pelos nomes comuns — `cargo`, `role` (o do Clint),
  `job_title`/`jobTitle`, `position`, `função`, `contact_role`… (sem acento, caixa nem
  separadores) —, na raiz do corpo ou dentro de `contact`, `contato`, `lead`, `person` ou
  `pessoa`; só valor de texto. Um caminho que o mapeamento já usa (ex.: `role` levado a um
  campo personalizado) fica de fora. Contato que volta com o cargo vazio ganha o cargo (R4.2).

## 9. Webhooks de saída (eventos)

- **R9.1** O Admin cadastra destinos: nome, URL, eventos assinados, cabeçalhos extras e um
  segredo gerado pelo sistema. Em produção a URL precisa ser HTTPS, e endereços de rede
  interna ou localhost são recusados (proteção contra SSRF), salvo se
  `WEBHOOKS_PERMITIR_REDE_INTERNA=true` (para sistemas internos como o TicketHub).
  **Ajuste da implementação (2026-10-20):** com essa liberação, um destino **interno**
  pode usar `http://` também em produção (ex.: TicketHub na rede do Docker); destino
  público continua exigindo HTTPS. Usuário e senha na URL são recusados.
- **R9.2** Eventos disponíveis na Fase 1: `contato.criado`, `contato.atualizado`,
  `negocio.criado`, `negocio.movido`, `negocio.ganho`, `negocio.perdido`,
  `atividade.criada`, `atividade.concluida`, `usuario.desligado` e `webhook.teste`.
- **R9.3** Envelope `{ id, evento, ocorridoEm, dados }`, com os cabeçalhos `X-CRM-Evento`,
  `X-CRM-Entrega`, `X-CRM-Timestamp` e `X-CRM-Assinatura: sha256=<hmac>` (HMAC-SHA256 de
  `timestamp + "." + corpo`). Tempo limite de 10 segundos.
- **R9.4** Entrega pela fila: sucesso é qualquer 2xx. Em caso de falha, novas tentativas em
  1 min, 5 min, 30 min, 2 h, 6 h e 24 h; depois disso, a entrega é marcada como falha e o
  Admin é avisado. Com 20 falhas seguidas, o destino é desativado automaticamente e o Admin
  é notificado.
  **Ajuste da implementação (2026-10-20):** as esperas são intervalos sucessivos (7
  tentativas em cerca de 32 h 36 min); as falhas seguidas contam por tentativa, não por
  entrega; redirecionamento (3xx) não é seguido e conta como falha.
- **R9.5** Cada tentativa fica registrada (status HTTP, duração, até 2 KB da resposta,
  erro). O Admin pode reenviar uma entrega e disparar um evento de teste.
- **R9.6** A ordem de entrega não é garantida; o consumidor deve usar o `id` do envelope
  para não processar o mesmo evento duas vezes.

## 10. Eventos de domínio, fila e notificações

- **R10.1** Efeitos colaterais (webhooks de saída, notificações, e no futuro automações e
  tempo real) usam uma **outbox**: o evento é gravado na mesma transação da alteração e um
  despachante o entrega à fila (pg-boss). Nada se perde se a API cair no meio.
  **Ajuste da Onda A (2026-10-26):** o **tempo real** (Socket.IO) também sai da outbox:
  só é emitido o que foi confirmado no banco, depois do commit, e uma emissão com mais de
  5 minutos de atraso é descartada (quem reconecta recarrega a tela pela API). Só o
  efêmero ("digitando…") é emitido direto. A entrega é "pelo menos uma vez": o front
  ignora repetidos pelo `id` do recurso.
- **R10.2** Notificações internas na Fase 1: lead ou negócio atribuído, passagem recebida,
  itens encaminhados por desligamento, atividade vencendo ou atrasada, falha ou desativação
  de webhook de saída (Admin) e equipe sem líder (Admin). Podem ser listadas, marcadas como
  lidas uma a uma ou todas de uma vez. O tempo real chega na Fase 2.
  **Ajuste da Onda A (2026-10-26):** a notificação nova chega na hora pelo tempo real
  (`notificacao.nova`, com a contagem do sino), e a consulta a cada 60 s fica só de
  reserva. Tipos novos: conversa atribuída, transferida, encaminhada por desligamento,
  mensagem nova do contato (para quem está fora do CRM), nota interna, prazo de
  primeira resposta ou de resolução estourado e avaliação baixa (para o líder), e
  menção no chat interno (R12.14, R15.5).
- **R10.3** Segredos (HMAC de entrada e de saída) ficam cifrados no banco com AES-256-GCM e
  a chave `CHAVE_CRIPTOGRAFIA`; depois de criados, só aparecem mascarados.

## 11. Convenções da API

- Rotas de negócio em `/api/v1/...`; `/api/saude` fica sem versão.
- Entrada validada por DTO (class-validator) com lista branca: campo desconhecido é erro.
- Erro padrão: `{ statusCode, erro, mensagem, detalhes?, requisicaoId }`, com mensagens em
  português.
- Listas paginadas com `pagina` e `porPagina` (máximo 100) e total; auditoria e logs usam
  cursor.
- Documentação OpenAPI em `/api/docs`, aberta em desenvolvimento e restrita ao Admin em
  produção.

## 12. Matriz de acesso (Fase 1)

O "setor" das colunas Líder e Membro é qualquer setor (de base ou criado, R1.6), salvo
onde uma regra prende o recurso a um setor de base. Nos funis, o nível efetivo da pessoa
(R5.9, R5.12) decide; acessos extras nunca configuram nem ampliam o BI.

| Recurso | Admin | C-level | Líder do setor | Membro do setor |
| --- | --- | --- | --- | --- |
| Gerenciar usuários | ✓ | — | — | — |
| Ver setores (ativos) | ✓ | ✓ | ✓ | ✓ |
| Criar, editar, desativar e reativar setores (R1.7–R1.11) | ✓ | ✓ | — | — |
| Ver usuários | todos | todos | sua equipe | a si mesmo |
| Buscar pessoas ativas para os acessos (`GET /usuarios/opcoes`, só o resumo) | ✓ | ✓ | ✓ (todos os setores) | — |
| Configurar funis e etapas (inclui visibilidade e acessos do funil) | todos | todos | do seu setor | — |
| Acessos do setor (quem mais vê os funis do setor) | todos | todos | do seu setor | — |
| Ver e mover negócios | todos | todos | todos os funis do seu setor (inclusive os restritos) | funis `SETOR` do seu setor: os seus e os sem responsável |
| Funil de outro setor ou restrito, por acesso (R5.11) | — | — | pelo nível: `VER` só vê; `MEMBRO` como membro; `GESTOR` vê e edita todos | idem; `VER` no próprio funil faz o membro ver todos e agir só nos seus |
| Reabrir e excluir negócio | ✓ | ✓ | do seu setor | — |
| Ver contatos e empresas | ✓ | ✓ | ✓ | ✓ |
| Editar contato/empresa | ✓ | ✓ | se o responsável é da sua equipe | se é o responsável |
| Anonimizar contato | ✓ | — | — | — |
| Ver atividades | todas | todas | da equipe | as suas (responsável ou criador) |
| Configurar passagens | ✓ | ✓ | — | — |
| Configurar rodízio | ✓ | ✓ | do seu setor | — |
| Webhooks de entrada e saída | ✓ | — | — | — |
| Auditoria | ✓ | ✓ | — | — |
| Logs técnicos | ✓ | — | — | — |

## 13. Cenários de aceitação (Fase 1)

Cada cenário vira um teste automatizado contra um Postgres real.

1. Base vazia + variáveis de ambiente → Admin criado; login exige troca de senha (R2.6, R2.7).
2. Hierarquia válida é aceita; membro com líder de outra área, ou líder sem C-level, é
   recusado com mensagem clara (R1.2).
3. Login → cookie → `auth/eu` responde; desligar o usuário → a requisição seguinte dele
   devolve 401 (R2.4).
4. Desligar um membro com 3 atividades pendentes, 1 concluída, 2 negócios abertos e 1
   contato → 3 atividades, 2 negócios e 1 contato vão para o líder; a concluída fica;
   o líder é notificado; a auditoria guarda as contagens (R7).
5. Desligar um líder → os itens vão para o C-level, os liderados passam a responder a ele e
   o Admin recebe "equipe sem líder" (R7.2, R7.3).
6. Membro cujo líder está inativo → os itens sobem direto para o C-level (R7.2).
7. Webhook de entrada com payload mapeado → 202; depois do processamento: contato com
   origem e UTM, negócio em Marketing / Novo lead, responsáveis alternando no rodízio; um
   segundo envio com o mesmo e-mail não duplica o contato e registra reconversão (R4.2, R8).
8. Assinatura HMAC inválida → 401 e recebimento com erro (R8.3).
9. Negócio de Marketing entra em "Qualificado (MQL)" → negócio criado no Comercial, vinculado
   e distribuído; repetir o movimento não cria um segundo (R5.7).
10. Negócio do Comercial ganho → status ganho, data de ganho e negócio no CS em
    "Boas-vindas" com o valor recorrente (R5.7).
11. Mover para perda sem motivo → 400 (R5.5).
12. Webhook de saída: um servidor de teste recebe `negocio.ganho` com assinatura válida;
    uma resposta 500 agenda nova tentativa; o sucesso marca a entrega como entregue (R9).
13. Visibilidade: um comercial não vê o negócio de outro; o líder comercial vê os dois; o
    marketing não vê o funil comercial (R5.9).
14. `UPDATE` direto em `eventos_auditoria` falha (R3.3).
15. 5 senhas erradas → a 6ª tentativa é bloqueada (429), mesmo com a senha certa (R2.5).

---

# Fase 2 — Onda A: atendimento e comunicação

## 14. Arquivos (R11)

- **R11.1** Arquivos (mídia das conversas, anexos do chat interno e das respostas rápidas,
  fotos de perfil, importações) ficam num armazenamento S3 próprio (MinIO no compose),
  nunca no banco nem no disco da API. O banco guarda nome original (limpo), tipo, tamanho,
  SHA-256, contexto (`MENSAGEM`, `CHAT`, `IMPORTACAO`, `AVATAR`, `OUTRO`), quem enviou e
  quando. A chave no armazenamento nunca sai da API.
- **R11.2** Tipos aceitos: imagens comuns (JPEG, PNG, GIF, WebP, AVIF, HEIC, BMP, TIFF),
  áudio (inclusive o gravado no navegador e a voz do WhatsApp), vídeo, PDF, Office e
  OpenDocument, texto (TXT, CSV, TSV, iCal, vCard, RTF) e zip. **Sempre recusados:** SVG,
  HTML, XHTML, XML, JavaScript e executáveis (415). O conteúdo é conferido pelos primeiros
  bytes: o que começa como página, SVG ou script é recusado mesmo com outro tipo declarado,
  e PNG, JPEG, GIF, WebP, PDF e os formatos zip precisam ter a assinatura do formato. Tipo
  genérico (`application/octet-stream`) é resolvido pela extensão do nome.
- **R11.3** Limites (413): 25 MB para imagem, áudio e vídeo; 100 MB para documentos,
  texto e zip; 5 MB para foto de perfil (só JPG, PNG, GIF ou WebP). Arquivo vazio é 400.
  Canais podem ter limites menores (chat do site: 10 MB; mídia do WhatsApp conferida antes
  do download).
- **R11.4** Download **só pela API** (`GET /api/v1/arquivos/:id`), com a mesma permissão do
  item a que o arquivo pertence: quem enviou sempre baixa; mídia de mensagem, quem vê a
  conversa (R12.5); anexo de resposta rápida, quem usa o Atendimento; anexo do chat
  interno, só os membros do canal — **nem o Admin** (R15.3); foto de perfil, qualquer
  pessoa logada; importação e outros, só o Admin. Quem não pode ver recebe 404 (não revela
  que o arquivo existe).
- **R11.5** O download vai com `X-Content-Type-Options: nosniff`, `Content-Disposition`
  seguro (imagens comuns, áudio, vídeo e PDF abrem no navegador; o resto é baixado) e,
  nos que não abrem, `Content-Security-Policy: default-src 'none'; sandbox`. Aceita
  `Range` (206, para o player de áudio e vídeo) e `If-None-Match` (304).
- **R11.6** Fora do CRM, só por link assinado com validade: o visitante do chat do site
  baixa os anexos da própria conversa por 24 horas (R14.3) e a Meta busca os anexos que o
  CRM envia (R14.9).
- **R11.7** Remover um arquivo marca a remoção (o registro fica para o histórico, com
  auditoria) e apaga o conteúdo do armazenamento só depois de a transação confirmar.

## 15. Atendimento omnichannel (R12)

- **R12.1** **Filas** organizam o atendimento: nome, setor (**Comercial**, **CS** ou um
  setor criado, ativo — o Marketing não usa o Atendimento; R1.6, R1.9), prazo de primeira
  resposta e de resolução (SLA, em minutos, opcionais), estratégia de distribuição
  (`RODIZIO`, `MENOR_CARGA` ou `MANUAL`), participantes e se está ativa. Admin e C-level
  configuram todas; o líder, as do seu setor.
  Uma fila com conversas em aberto não pode ser excluída nem mudar de área (422). Cada
  canal tem uma fila padrão, que recebe as conversas novas.
- **R12.2** **Entrada:** cada mensagem que chega por um canal identifica o contato pelo
  identificador do canal (telefone do WhatsApp, e-mail, id do Instagram ou do Messenger,
  visitante do chat do site — único por tipo e valor); sem ele, pelo e-mail ou telefone
  (deduplicação da R4.2); sem nenhum, cria o contato com a origem do canal e grava o
  identificador. Repetir uma mensagem com o mesmo id externo no mesmo canal não a duplica.
- **R12.3** **Uma conversa em aberto por contato e canal** (índice único no banco).
  Status: `ABERTA`, `PENDENTE` (esperando o contato) e `RESOLVIDA`; "em aberto" é aberta
  ou pendente. Mensagem do contato numa conversa pendente a devolve para aberta; numa
  resolvida, abre uma conversa nova (salvo a nota da pesquisa, R12.13).
- **R12.4** **Distribuição** da conversa nova pela fila: participam os membros **ativos**
  da área da fila que **já ativaram o acesso** (o mesmo ajuste da R5.8), menos os retirados
  à mão; com lista definida, só os da lista (que pode incluir o líder). `RODIZIO` segue
  ordem estável com ponteiro salvo na fila, sob trava; `MENOR_CARGA` escolhe quem tem menos
  conversas em aberto (empate pelo rodízio); `MANUAL` não escolhe ninguém. Sem candidato
  (ou em `MANUAL`), a conversa fica **sem responsável** na fila, para alguém assumir. Quem
  recebe é notificado.
- **R12.5** **Visibilidade:** Admin e C-level veem todas as conversas; o líder, as das
  filas da sua área e as que estão com ele; o membro, as que estão com ele e as **sem
  responsável** das filas da sua área. O Marketing não acessa o Atendimento (403). Conversa
  sem fila e sem responsável só aparece para Admin e C-level. O que a pessoa não vê
  responde 404 — inclusive a mídia (R11.4) e a sala de tempo real da conversa (R12.14).
- **R12.6** **Assumir:** quem vê uma conversa sem responsável pode assumi-la (409 se outra
  pessoa assumiu antes). Responder uma conversa sem responsável também a assume. Os
  colegas que deixam de ver a conversa saem da sala de tempo real dela na hora.
- **R12.7** **Transferência** para uma pessoa e/ou outra fila, com nota opcional (vira
  nota interna). Para alguém de outra área, é preciso escolher também uma fila da área
  dessa pessoa; pessoa desligada, do Marketing ou fila desativada são recusadas (422).
  Transferir só para a fila redistribui pela estratégia dela. Fica no histórico de
  atribuições (quem, de quem, para quem, motivo e quando), é auditada e notifica quem
  recebe.
- **R12.8** **Resolver** grava quando e quem resolveu (409 se já está resolvida) e, se o
  canal tem a pesquisa ligada, pergunta a nota (R12.13). **Reabrir** volta a conversa para
  aberta com o responsável anterior (se ainda ativo; senão, com quem reabriu); recusa (409)
  se o contato já tem outra conversa em aberto no mesmo canal.
- **R12.9** **Notas internas** ficam na conversa, só para a equipe — nunca vão ao contato;
  a nota de outra pessoa notifica o responsável. A conversa também tem prioridade,
  assunto, etiquetas (normalizadas como na R4.7) e pode ser ligada a um negócio **do mesmo
  contato**. "Criar negócio" a partir da conversa usa o funil-base da área da fila (ou o
  escolhido), com a origem do canal, e liga o negócio à conversa. A mensagem de sistema
  "criou o negócio" fica na conversa e é vista por todos que veem a conversa, mesmo por quem
  não vê o funil do negócio (o vínculo `negocioId` some para essa pessoa, R5.9; o texto da
  mensagem não — limite conhecido, de 2026-11-10).
- **R12.10** **Envio:** a mensagem da equipe nasce `PENDENTE` e vai para a fila de envio
  do canal; o status só avança (`ENVIADA` → `ENTREGUE` → `LIDA`), conforme o canal informa.
  Falha definitiva marca `FALHOU` com o motivo em português, visível na bolha, e "tentar
  de novo" a devolve para `PENDENTE`; falha passageira é tentada de novo 3 vezes, com
  espera crescente (15 s, 30 s, 60 s). `FALHOU` só vale antes da entrega. Não se envia em
  conversa resolvida nem por canal desativado (422); na Meta, fora da janela de 24 h
  (R14.8).
- **R12.11** **Horário de atendimento** por canal (fuso e intervalos por dia da semana;
  sem horário = 24 horas). Fora do horário, o canal responde a mensagem automática
  configurada **uma vez por conversa em cada período fechado**.
- **R12.12** **SLA:** a fila define o prazo da **primeira resposta** (até a primeira
  mensagem da equipe) e o de **resolução**, em minutos corridos contados da chegada — ou da
  abertura seguinte do canal, quando a conversa chega fora do horário. Um job a cada
  minuto avisa o líder (o líder direto de quem atende, se for da área da fila; senão, os
  líderes da área) **uma vez por prazo** estourado. Conversa começada pela equipe
  (R12.16) só tem o prazo de resolução. A lista mostra o selo de prazo estourado.
- **R12.13** **Pesquisa de satisfação:** com a pesquisa ligada no canal, resolver envia a
  pergunta (nota de 1 a 5; texto configurável). A resposta vale por **24 horas**: a nota
  chega como a próxima mensagem do contato ("5", "nota 4", "3 - demorou", estrelas) ou por
  botões do canal; fica na conversa resolvida (que não reabre), com o comentário, e o
  contato recebe um agradecimento. Nota **1 ou 2** avisa o líder de quem atendeu. Depois
  das 24 horas, ou com um texto que não é nota, a mensagem abre conversa nova.
- **R12.14** **Tempo real e avisos:** conversas e mensagens chegam na hora a quem as vê
  (salas por área, por pessoa e por conversa, com verificação da R12.5); o menu mostra
  quantas conversas com mensagens não lidas a pessoa atende. O responsável que está fora
  do CRM é notificado na primeira mensagem não lida de uma sequência.
- **R12.15** **Respostas rápidas:** atalho (até 40 caracteres, sem espaço nem `/`; único
  no mesmo alcance), título, texto e anexo opcional. Globais (Admin e C-level) ou de uma
  área (também o líder dela). O texto aceita variáveis da lista (`{{contato.nome}}`,
  `{{contato.primeiroNome}}`, `{{usuario.primeiroNome}}`, `{{saudacao}}`…), validadas ao
  salvar e aplicadas à conversa antes de enviar, para a pessoa revisar.
- **R12.16** **Conversa começada pela equipe:** quem usa o Atendimento pode começar uma
  conversa com um contato num canal que permite (WhatsApp, e-mail) e ela fica com quem
  começou. Se o contato já tem uma em aberto no canal, continua por ela (409 se a pessoa
  não a vê).
- **R12.17** **Desligamento (R7):** as conversas em aberto de quem sai vão para o mesmo
  destinatário dos outros itens, com o histórico, um aviso em cada conversa e uma
  notificação com o total.
- **R12.19** **Começar pelo contato:** o botão de WhatsApp do contato (e do negócio, da
  atividade e do quadro) busca a conversa em aberto dele no WhatsApp
  (`GET /atendimento/conversas?contatoId=…&status=ABERTA&status=PENDENTE&tipoCanal=WHATSAPP&tipoCanal=WHATSAPP_OFICIAL`,
  mais recente primeiro): se existe, abre essa; se não, começa uma pela rota da R12.16.
  No WhatsApp oficial a primeira mensagem é um template aprovado (R28.4): a lista vem de
  `GET /atendimento/canais/:id/templates`, no formato dos templates da conversa, com a
  janela fechada e um aviso; canal que não usa templates devolve `suportado=false` e lista
  vazia; canal inexistente, 404. Quem não usa o Atendimento não vê a lista (403). Contato
  sem telefone: 422 (`sem_destino`); texto livre no oficial: 422 (`apenasTemplate`).
  A janela oferece só os canais de WhatsApp ativos e conectados: `GET /atendimento/canais`
  traz `conectado` (WhatsApp: número `CONECTADO` no gateway; oficial: sem erro registrado;
  outros canais: `null`). A atividade traz o telefone do contato para o botão só aparecer
  quando há para onde mandar.
- **R12.18** **Métricas para o BI:** por período (padrão 30 dias, máximo 1 ano), geral,
  por fila, por canal e por pessoa — conversas novas, tempo da primeira resposta, tempo de
  resolução, cumprimento do SLA, satisfação (média e respostas), mensagens enviadas e
  situação atual. Admin e C-level veem tudo; o líder, a sua área; o membro não (403).

## 16. WhatsApp (R13)

- **R13.1** **Gateway próprio** (Baileys, conexão direta por WebSocket, sem navegador e sem
  serviço de terceiros), num processo separado da API (mesma imagem). Vários números, cada
  um ligado a um canal `WHATSAPP` do Atendimento. Só o Admin cadastra, conecta, desconecta,
  pausa e exclui números.
- **R13.2** **Conexão por QR:** conectar gera o QR (o primeiro vale 60 s, os seguintes
  20 s, renovados sozinhos) e o mostra ao vivo a quem gerencia os canais. Status:
  `DESCONECTADO`, `AGUARDANDO_QR`, `CONECTANDO`, `CONECTADO`, `ERRO` e `BANIDO`, sempre com
  o motivo em português. O mesmo celular não pode ficar conectado em dois canais. QR não
  lido volta para desconectado. Cada mudança de status é auditada em nome de quem pediu.
- **R13.3** A **sessão** (chaves do WhatsApp) fica no Postgres, **cifrada** com a
  `CHAVE_CRIPTOGRAFIA` — nada em disco. Ao subir, o gateway reconecta os números que
  estavam conectados; uma queda comum reconecta com espera crescente (de 2 s a 5 min);
  "desconectar" pelo CRM ou pelo celular apaga as chaves e marca desconectado.
- **R13.4** **Recebimento:** mensagens de grupos, status e canais do WhatsApp são
  ignoradas. A mídia recebida é conferida (tipo e tamanho, R11) antes do download e salva
  antes de a mensagem entrar no Atendimento; se o download falhar, a mensagem entra sem a
  mídia. "Digitando…" vai nos dois sentidos.
- **R13.5** **Envio** pela fila durável de cada número, uma mensagem por vez; o gateway
  não envia duas vezes a mesma mensagem. Áudio gravado no navegador vira mensagem de voz
  (ogg/opus, convertido com ffmpeg); imagem e vídeo levam miniatura.
- **R13.6** **Proteções anti-banimento** (configuráveis por número): espera aleatória
  entre dois envios (padrão de 2 a 6 s); "digitando…" (ou "gravando…") antes de cada
  envio, proporcional ao texto (até 4 s); limite diário (padrão 1.000) com **aquecimento**
  do número novo (nos primeiros 14 dias o limite cresce aos poucos, a partir de 20 por dia
  — o excedente fica para o dia seguinte); verificação de que o telefone tem WhatsApp
  antes de uma mensagem ativa, com cache de 7 dias; pausa automática depois de 5 falhas
  seguidas, de um limite imposto pelo WhatsApp, de erro grave ou de banimento (reconectar
  pelo CRM tira a pausa automática); pausa manual, que adia os envios (a cada 5 min, por
  até 24 h, depois falham).
- **R13.7** **Opt-out (R4.6):** mensagem **ativa** — a que não é resposta a uma conversa
  aberta pelo contato — para quem pediu para não receber falha sem sair. O limite diário
  vale para as ativas; as respostas contam no total, mas só são barradas se o número for
  configurado para isso.
- **R13.8** **Modo simulado** (`WHATSAPP_SIMULADO=true`): mesmo fluxo com um transporte
  falso (QR de mentira, conexão em segundos, status enviada → entregue → lida, telefones
  terminados em `0000` sem WhatsApp, injeção de mensagens recebidas). Para
  desenvolvimento, testes e demonstração — nunca com número real.
- **R13.30** **Ligações no WhatsApp não oficial:** o canal não transporta o áudio; a ligação
  (voz ou vídeo, uma por id de chamada; grupos e chamadas do próprio número são ignorados)
  é só **registrada**. O gateway publica o evento `ligacao` e a API, como "WhatsApp"
  (SISTEMA) e de forma idempotente por (canal, chamada) — a chave é o `idExterno`
  `ligacao:<id>` do aviso de sistema —, acha ou cria o contato e a conversa
  (como na ligação da API oficial), grava o aviso na conversa ("Ligação de voz|vídeo
  recebida pelo WhatsApp às HH:MM…", metadados `ligacaoWhatsapp`), sobe a conversa na lista
  e avisa o responsável (sem responsável: líderes do setor da fila; sem líder: Admins) com a
  notificação `ligacao.perdida`. Não cria `Ligacao`, não dispara turno do SDR e não conta
  como resposta do contato. **Configuração por número** (só o Admin; auditada, como as
  proteções): `recusarLigacoes` (padrão desligado: o celular toca) e `mensagemLigacao`
  (até 1000 caracteres; padrão "Olá! Por aqui não atendemos ligações…"; vazio = só recusa).
  Com a recusa ligada o gateway chama o `rejectCall` (falha vira `rejeitada: false`, sem
  derrubar nada) e a API manda a mensagem como saída automática, sem autor — exceto para
  contato em opt-out (R4.6).
- **R13.31** **Ligações pelo CRM no WhatsApp não oficial (G14):** opção por número "Fazer e atender
  ligações pelo CRM" (só o Admin; `configuracao.ligacoesAtivas`, auditada em
  `whatsapp.ligacoes_ativadas|desativadas`). Ligar a opção pareia um **segundo aparelho** do número
  no serviço `ligacoes-wa` (QR em `GET|POST /whatsapp/numeros/:id/ligacoes[/parear]`, tempo real
  `whatsapp.ligacoes`; estado `ligacoes_estado` DESCONECTADO|PAREANDO|CONECTADO). Com a opção ligada
  e o aparelho CONECTADO, a ligação de **voz** não é recusada pela R13.30 nem gera o aviso dela:
  vira uma `Ligacao` com provedor `WHATSAPP_NAO_OFICIAL` e segue a R29 (toca para os atendentes como
  a do oficial, **45 s** de toque, o primeiro a atender leva; toque esgotado ou recusa de todos
  recusam no WhatsApp; ninguém livre = PERDIDA `sem_atendente` **sem** recusar — o celular continua
  tocando; atendida no celular = `deixou_de_tocar` `atendida_no_celular` e EM_ANDAMENTO sem
  atendente; recusada no celular = PERDIDA `recusada_no_celular`). Vídeo continua na R13.30. Não
  conta permissão nem limites da Meta e não manda a mensagem automática de perdida. Ligar
  (`POST /ligacoes` com `canalId` do número, sem SDP): CHAMANDO → TOCANDO → EM_ANDAMENTO →
  ENCERRADA; sem WhatsApp no telefone = FALHOU `sem_whatsapp` (422), serviço fora = FALHOU
  `servico_indisponivel` (503). O serviço manda eventos a `POST /interno/ligacoes-wa/eventos`
  (token `LIGACOES_WA_TOKEN_INTERNO`, idempotentes por número+chamada+tipo); a API comanda o serviço em
  `LIGACOES_WA_URL_INTERNA`. Áudio: WebSocket `/api/v1/ligacoes/:id/audio-ao-vivo`, só o atendente da
  ligação ativa (PCM16 mono 16 kHz, quadros de 20 ms), repassado byte a byte ao serviço. Em produção
  sem o token o recurso fica desligado (a API sobe com aviso). Serviço SIMULADO (mesmo contrato) para
  testes e o ambiente dos agentes: `node dist/ligacoes/nao-oficial/simulador/main.js`.
  **Motor real (WhatsApp Web):** o `ligacoes-wa` abre o WhatsApp Web num Chromium headless **por número**
  (perfil persistente em `LIGACOES_WA_DADOS/numeros/<numeroId>`; reabre sozinho os números com sessão ao
  reiniciar; `DELETE` desconecta o aparelho no WhatsApp, fecha o Chrome e apaga o perfil). Pareamento pelo QR
  do WhatsApp Web (renova sozinho; sem leitura em 5 min fecha e volta a DESCONECTADO); telefone do aparelho lido
  do próprio WhatsApp Web; voltar ao QR depois de conectado = desconectado pelo celular (DESCONECTADO,
  desvinculado, perfil apagado). Ligações lidas do modelo interno de chamadas da página: só **voz 1:1** vai ao
  CRM (vídeo e grupo ficam com a R13.30), **uma por número** (a segunda recebida é ignorada e toca só no
  celular; ligar ocupado = 409), recebida cujo telefone não se resolve (LID sem mapeamento) não vai ao CRM (log
  `[whatsapp-web]`). Atender/recusar/desligar por clique nos botões da ligação; ligar pela função interna do
  WhatsApp Web, que antes confere se o telefone tem WhatsApp (sem = 422 `sem_whatsapp`); se a chamada não
  aparecer em 15 s, 422 `whatsapp_recusou`. Atendida no celular = `ligacao.atendida {por: celular}` e, quando
  some da página, `encerrada {noCelular: true}`. Chrome caído no meio = `encerrada {motivo: falha}` e o Chrome
  reabre sozinho. Áudio: script injetado captura a voz do cliente no WebAudio da página (reamostrada para
  16 kHz) e troca o microfone por um de 16 kHz alimentado pelo WebSocket (fila de até 0,5 s; mudo do atendente
  é do navegador do CRM). Tudo o que depende do WhatsApp Web por dentro fica em
  `motor-whatsapp-web/whatsapp-web.ts`.

## 17. Canais: chat do site, e-mail, Instagram e Messenger (R14)

- **R14.1** **Chat do site:** o Admin cria o canal com os domínios onde o widget roda
  (`https://*.site.com.br` vale para os subdomínios), a aparência (cores, título, tema
  claro/escuro/automático, posição), o meio de contato pedido (e-mail, telefone ou um dos
  dois), o texto do consentimento e se aceita anexos; a tela mostra o trecho de
  instalação. O widget é um script único, sem dependências, com menos de 40 KB.
- **R14.2** As rotas do widget são públicas, com **CORS só para os domínios do canal** (e
  o próprio CRM) e limites por IP (120 por minuto) e por visitante (20 mensagens por
  minuto, 10 anexos a cada 10 minutos, 10 cadastros por IP a cada 10 minutos). O
  formulário inicial exige nome, o meio de contato do canal e o **consentimento LGPD**;
  o contato é encontrado ou criado (R4.2) com o consentimento e as UTMs da página. O
  visitante recebe um token (vale 90 dias), sempre enviado no corpo, nunca na URL.
- **R14.3** **Privacidade do visitante:** cada navegador é um visitante; ele vê só as
  próprias mensagens e as respostas dirigidas a ele, a partir de quando entrou — outro
  navegador com o mesmo e-mail cai na mesma conversa (R12.3), mas não lê o que o primeiro
  escreveu. A equipe responde a quem escreveu por último. Anexos até 10 MB, baixados pelo
  visitante por link assinado de 24 h.
- **R14.4** No chat do site a mensagem fica `ENTREGUE` quando o widget confirma e `LIDA`
  quando ela aparece com o painel aberto e a aba visível. Fora do horário, o widget mostra
  o aviso e quando o atendimento volta.
- **R14.5** **E-mail:** o canal lê uma caixa por IMAP (varredura a cada minuto, só
  mensagens que chegaram **depois** de o canal ser criado) e responde por SMTP; a senha
  fica cifrada e há teste de conexão. O corpo é mostrado **só como texto** (a parte texto,
  ou o texto extraído do HTML), sem a citação da mensagem anterior — nunca HTML. Os
  anexos vão para o armazenamento de arquivos (R11).
- **R14.6** **Encadeamento:** a resposta sai com `In-Reply-To` e `References`, assunto
  "Re: …" e a assinatura do canal; a volta do cliente entra na mesma conversa pelo
  `Message-ID`/`In-Reply-To`/`References`. O contato é o endereço do `Reply-To` (ou, sem
  ele, o remetente) — o mesmo para onde a resposta vai. Reimportar o mesmo e-mail não
  duplica mensagem nem anexo.
- **R14.7** **Instagram e Messenger (Graph API da Meta):** credenciais por canal (app id,
  app secret, id da página, token da página, id da conta do Instagram), com os segredos
  cifrados e mascarados, e um token de verificação gerado pelo CRM. O webhook público
  responde ao desafio de verificação só com esse token (403 com outro) e **exige a
  assinatura** `X-Hub-Signature-256` do corpo com o app secret (401 sem ela ou errada:
  nada entra). Os eventos são processados por fila; ecos das próprias mensagens são
  ignorados; o nome do contato vem do perfil.
- **R14.8** **Janela de 24 horas** da Meta: a resposta comum só é aceita até 24 horas
  depois da última mensagem do contato. Fora dela a tela avisa e o envio é recusado (422);
  a recusa da Meta também vira falha definitiva com o motivo.
- **R14.9** Anexos recebidos da Meta são baixados só por HTTPS (conferido em cada
  redirecionamento), com limite de tamanho, e não são baixados de novo numa nova
  tentativa; os enviados vão por link assinado da API. Numa mensagem com anexo e texto, a
  parte que já chegou ao contato não é reenviada.
- **R14.10** **Prova da chave secreta (`appsecret_proof`):** toda chamada à Graph API da Meta feita
  com **token de acesso** leva `appsecret_proof` (HMAC-SHA256 do token com a chave secreta do app que o
  emitiu, em hexadecimal), para o app da Meta poder ligar "Exigir chave secreta do aplicativo". Vale para
  o WhatsApp oficial (mensagens, mídia, templates, número e ligações, R28/R29), o Instagram e o Messenger
  (R14.7) e o Facebook Lead Ads (R32.14: páginas, formulários, assinatura, leads e reconciliação), sempre com a
  chave do app **da própria conexão** (canal ou conexão do Facebook; no token de página colado, o app
  informado). O token continua só no cabeçalho `Authorization`; a prova vai na query (GET, POST e DELETE).
  Ficam sem prova, por não usarem token de acesso: a troca do código do OAuth (`client_secret`), a conferência
  do par ID + segredo (token de app `id|segredo`, R32.22) e o download do arquivo na CDN da Meta (a URL
  devolvida pelo `GET /{media_id}`, que já vem assinada pela Meta). **Conexão sem a chave secreta guardada:**
  a chamada segue sem a prova (como antes) e a API registra um aviso, sem dados sensíveis, no máximo a cada
  10 minutos; com a opção ligada na Meta, essa conexão deixaria de funcionar. O ponto único é
  `src/comum/meta/prova-da-chave.ts`.

## 18. Chat interno da equipe (R15)

- **R15.1** **Canais padrão:** o "Geral" reúne todas as pessoas ativas; cada setor ativo
  (Marketing, Comercial, CS e os criados, R1.6) tem o seu canal, com as pessoas do setor e
  o C-level (o Admin fica só no Geral). Os membros acompanham o papel e o setor
  automaticamente (ao subir a API, a cada minuto, no desligamento e sempre que a pessoa usa
  o chat); o canal de um setor criado aparece na sincronização seguinte e o nome acompanha
  o do setor (R1.11). Setor desativado: o canal fica, sem membros automáticos. Não dá para
  sair, renomear nem arquivar um canal padrão — só silenciar.
- **R15.2** **Grupos:** qualquer pessoa cria e vira administradora. Quem administra
  renomeia, muda a descrição, adiciona pessoas ativas (até 200), tira pessoas, dá ou tira
  a administração (sempre fica alguém administrando) e arquiva ou desarquiva; grupo
  arquivado fica só para leitura. Quem sai passa a administração ao membro mais antigo; o
  grupo que fica vazio é arquivado. Quem é desligado sai dos grupos, com um aviso. Cada
  mudança gera um aviso no grupo e é auditada.
- **R15.3** **Conversas diretas:** uma por par de pessoas, criada sob demanda, e
  **privadas** — nem o Admin vê a conversa, as mensagens, os anexos, a busca ou o tempo
  real dela; a auditoria guarda só quem iniciou. Com a outra pessoa desligada, a conversa
  fica só para leitura.
- **R15.4** **Mensagens:** texto de até 4.000 caracteres e/ou um anexo (do contexto do
  chat, enviado por quem escreve, usado uma vez só), resposta a outra mensagem; só o autor
  edita ou exclui as próprias — a exclusão apaga o texto e remove o anexo (R11.7).
- **R15.5** **Menções** (`@nome`, gravadas como `<@id>`, até 20 por mensagem) só de membros
  do canal; notificam a pessoa mencionada com o link da mensagem, mesmo com o canal
  silenciado. Na edição, só as menções novas notificam.
- **R15.6** **Referências** a negócio, contato e empresa (até 10 por mensagem) viram links;
  negócio só se quem escreve o vê (R5.9). Item excluído aparece como "item indisponível".
- **R15.7** **Não lidas e busca:** contam as mensagens de outras pessoas depois da última
  leitura; o total do menu soma os canais não silenciados e não arquivados, mais as
  menções nos silenciados. A busca ignora acentos e maiúsculas, só nos canais da pessoa,
  sem mensagens excluídas.

## 19. Tempo real e matriz de acesso (Fase 2 — Onda A)

- Negócios não têm evento próprio no tempo real (o quadro é recarregado pela tela): o que
  sai pelo socket com dados de negócio é a notificação (`notificacao.nova`), só na sala do
  responsável — que sempre atua no funil (R5.13). Por isso nenhuma sala por funil é
  necessária e mudar acessos não exige reentrar em salas; um evento de negócio futuro precisa
  ir só a quem vê o funil (R5.9).
- O tempo real (Socket.IO) aceita só quem tem sessão válida (cookie) vinda de uma origem
  permitida (R2.9); com troca de senha pendente (R2.7) a conexão é recusada. Sair,
  desligamento ou sessão expirada derrubam os sockets da sessão na hora (R2.4). Entrar na
  sala de uma conversa ou de um canal do chat confere a permissão (R12.5, R15).

| Recurso | Admin | C-level | Líder (Comercial, CS e setores criados) | Membro (Comercial, CS e setores criados) | Marketing |
| --- | --- | --- | --- | --- | --- |
| Ver e atender conversas | todas | todas | filas do setor + as suas | as suas + sem responsável do setor | — |
| Assumir, transferir, resolver, reabrir | ✓ | ✓ | nas que vê | nas que vê | — |
| Configurar filas | todas | todas | do setor | — | — |
| Respostas rápidas (gerenciar) | todas | todas | do setor | — | — |
| Horário, fila padrão e satisfação do canal | ✓ | ✓ | — | — | — |
| Canais (WhatsApp, chat do site, e-mail, Meta) | ✓ | — | — | — | — |
| Métricas do Atendimento | todas | todas | do setor | — | — |
| Chat interno | ✓ (sem ler diretas alheias) | ✓ | ✓ | ✓ | ✓ |

## 20. Cenários de aceitação (Fase 2 — Onda A)

Continuam a numeração da seção 13; cada um tem teste automatizado contra um Postgres
real ("cenário N" no nome do teste).

16. Arquivo SVG ou HTML, inclusive com outro tipo declarado, é recusado (415); acima do
    limite do contexto, 413 (R11.2, R11.3).
17. Mídia de uma mensagem: quem vê a conversa baixa com `nosniff` e `Content-Disposition`;
    quem não vê recebe 404. Anexo do chat interno: só os membros do canal, nem o Admin
    (R11.4, R11.5).
18. Mensagem recebida por um canal cria contato, identificador, conversa na fila padrão e
    mensagem; repetir o mesmo id externo não duplica, e a mensagem seguinte entra na mesma
    conversa (R12.2, R12.3).
19. Conversas novas numa fila em rodízio alternam entre os membros ativos da área que já
    ativaram o acesso; quem tem convite pendente fica fora até ativar — também no rodízio
    de leads (R12.4, ajuste da R5.8).
20. Visibilidade: Admin e C-level veem tudo; o líder, as filas da área; o membro, as suas
    e as sem responsável da área; o Marketing não acessa (R12.5).
21. Transferir para uma pessoa com nota grava o histórico, a nota interna, a notificação e
    a auditoria (R12.7).
22. Fora do horário, a resposta automática sai uma vez por período, e o SLA conta da
    abertura seguinte (R12.11, R12.12).
23. SLA de primeira resposta estourado: o job avisa o líder uma vez; responder antes do
    prazo evita o aviso (R12.12).
24. Resolver com a pesquisa ligada: "5" em até 24 horas grava a nota sem reabrir; depois
    disso, a mensagem abre conversa nova; nota 1 ou 2 avisa o líder (R12.13).
25. Envio com falha definitiva fica `FALHOU` com o motivo; "tentar de novo" volta a
    `PENDENTE` e envia (R12.10).
26. WhatsApp no gateway simulado (processo de verdade): conectar mostra o QR e chega a
    `CONECTADO`; a mensagem do simulador vira conversa; o envio vai até `LIDA` (R13.2,
    R13.5, R13.8).
27. Proteções: mensagem ativa para quem pediu opt-out falha e a resposta ao contato sai;
    passado o limite diário (com aquecimento), a ativa fica para o dia seguinte (R13.6,
    R13.7).
28. Chat do site: sem consentimento o visitante não entra; outro navegador com o mesmo
    e-mail não lê o que o primeiro escreveu (R14.2, R14.3).
29. E-mail: só mensagens novas, corpo em texto sem HTML nem citação, resposta com
    `In-Reply-To`/`References` e a volta na mesma conversa (R14.5, R14.6).
30. Meta: webhook sem assinatura ou com assinatura errada é 401 e nada entra; fora da
    janela de 24 horas o envio é recusado (R14.7, R14.8).
31. Chat interno: o Geral e o canal da área nascem pelo papel; a menção notifica com link;
    a conversa direta é privada até para o Admin (R15.1, R15.3, R15.5).
32. Tempo real: sem sessão a conexão é recusada; sair derruba o socket; entrar na sala de
    uma conversa que a pessoa não vê é recusado (seção 19, R12.5).
33. Jornada do atendimento: mensagem pelo WhatsApp simulado → conversa distribuída e
    avisada em tempo real → resposta com resposta rápida até `LIDA` → negócio criado da
    conversa e citado no chat interno → resolução com nota 5 → métricas da fila
    (R12, R13, R15).

---

## 21. Importação de contatos e empresas (R16)

- **R16.1** **Quem importa:** Admin, C-level e líderes (permissão `importarContatos`);
  membro recebe 403. Cada pessoa vê e baixa só as próprias importações; Admin e C-level
  veem todas (R16.9).
- **R16.2** **Arquivo e prévia:** CSV ou XLSX enviado como arquivo do contexto
  `IMPORTACAO` (R11), até **50 mil linhas** (acima disso, 422). O servidor detecta
  codificação (UTF-8 ou Windows-1252) e separador (`,` `;` tabulação `|`), lê o cabeçalho
  e devolve as colunas, a prévia das primeiras linhas e um mapeamento sugerido pelo nome
  da coluna. Arquivo que não é planilha, planilha sem linhas ou arquivo de outra pessoa
  são recusados. Planilha XLSX usa a primeira aba (ou a escolhida em `leitura`); é lida
  em fluxo, recusada ao passar de 50 mil linhas ou de 200 colunas no cabeçalho, e o
  contexto `IMPORTACAO` aceita até 10 MB.
- **R16.3** **Mapeamento:** coluna → campo (nome, e-mail, telefone, empresa, cargo,
  origem, etiquetas, UTM e `campos.<chave>` para campos personalizados; para empresas,
  nome, CNPJ, UF etc.). Cada campo recebe no máximo uma coluna; para contatos, o início
  exige **nome** e e-mail ou telefone mapeados. Mapeamentos podem ser salvos como
  **modelo** (auditado) e aplicados a outra planilha pelos nomes das colunas. Para
  contatos há também os campos `responsavel` (e-mail ou nome), `negocio.funil`,
  `negocio.etapa`, `negocio.titulo`, `negocio.valor` e `negocio.valorRecorrente`
  (R16.12); a lista de campos vem agrupada (`grupo`: Contato, Negócio, Empresa, Parcela).
  O modelo guarda também filtro, negócio e DDI; ao aplicar, regras de filtro de colunas que
  o arquivo novo não tem são descartadas e o negócio que não serve mais some em silêncio.
- **R16.4** **Processamento:** em fila, em lotes de 100 linhas, **linha a linha pelos
  mesmos serviços da criação manual** (normalização R4.1 e deduplicação R4.2, origem
  `IMPORTACAO` com o detalhe informado, etiquetas e campos personalizados). A linha
  inválida (sem nome, e-mail ou telefone inválido, CNPJ inválido) não derruba as outras:
  vira "erro" com o motivo e o número da linha; telefone inválido com e-mail válido
  importa e avisa. O progresso vai ao vivo (`importacao.progresso`) a cada lote.
- **R16.5** **Duplicados** (já existe contato com o e-mail ou telefone, ou empresa com o
  mesmo CNPJ ou nome): *atualizar só os vazios* (padrão), *ignorar* (não toca no
  existente) ou *sobrescrever* (troca pelos valores da planilha).
- **R16.6** **Responsável:** quem importou (R4.5), uma pessoa fixa ao alcance de quem
  importa, ou rodízio da área (R5.8); só vale para contatos criados, nunca troca o
  responsável de quem já existe. Com a coluna `responsavel` (R16.12) ela tem prioridade.
  **U4:** quem não é da diretoria só faz rodízio do próprio setor (403). XLSX que descompacta em mais de 100 MB ou
  com razão de compressão acima de 100:1 é recusado antes de abrir (422, "bomba de zip").
- **R16.7** **Cancelar e retomar:** cancelar antes de processar não importa nada; depois
  de concluída, não cancela. Se o processo cair, a retomada continua depois da última
  linha gravada e os contadores somam tudo; `filtradas` é recalculado do arquivo (não
  somado), então retomar não o conta em dobro nem pula linhas.
- **R16.8** **Auditoria e relatório:** o resumo da importação é auditado (`criada`,
  `iniciada`, `concluida`, `cancelada`, `falhou`, com as contagens) **e** cada contato ou
  empresa criado ou reconvertido tem o seu próprio evento de auditoria
  (`contato.criado`, `contato.reconvertido`…), com ator = quem importou. No fim, a API
  gera o **relatório XLSX** (resumo, problemas com número da linha e motivo, resultado de
  cada linha) e publica o evento de domínio `importacao.concluida`. Se quem importou foi
  desligado antes de processar, a importação falha sem importar nada.
- **R16.9** **Download:** a planilha enviada e o relatório só são baixados por quem
  importou, Admin e C-level.
- **R16.10** **Planilha modelo:** `GET /importacoes/planilha-modelo?tipo=` devolve um XLSX
  para cada tipo (contatos, empresas, parcelas). A 1ª aba (a que a importação lê) tem só o
  cabeçalho, com o rótulo de cada campo — reconhecido sozinho pelo mapeamento sugerido —,
  sem linhas de exemplo; colunas de telefone, CNPJ, número, contrato e Pix ficam em formato
  texto e as de data e valor em formato de data e de número. A 2ª aba, "Como preencher",
  explica cada coluna e as regras (etiquetas separadas por vírgula, campos personalizados,
  limites). Mesma permissão de importar (R16.1); para parcelas, a mesma da criação (R22.1).
- **R16.11** **Filtro da planilha:** de 1 a 10 regras (`coluna`, `operador`, `valor`) sobre
  **qualquer coluna do arquivo**, mapeada ou não, combinadas por `TODAS` (E) ou `QUALQUER`
  (OU). Operadores: igual, diferente, contém, não contém, começa com, termina com, um de
  (`,` ou `;`), vazio, preenchido, maior que, menor que. Texto comparado sem acento, caixa
  nem espaços extras; maior/menor comparam datas (`dd/mm/aaaa` ou data do XLSX) e, senão,
  números (`1.234,56`, `1234.56`, `R$ 1.234,56`); outra coisa dá falso. A prévia mostra só as
  linhas que passam (com o `numero` original) e `linhasNoFiltro`. Linha fora do filtro **não
  vira linha da importação** e soma em `filtradas`. Iniciar sem nenhuma linha no filtro é 422
  ("Nenhuma linha da planilha passa no filtro."). Coluna inexistente, operador sem valor ou
  mais de 10 regras são 400.
- **R16.12** **Negócio por importação (só contatos):** o cartão "Negócio para todos" (`negocio`:
  funil, etapa, título e valor opcionais) e/ou as colunas `negocio.*` criam um negócio para
  cada contato resolvido (criado, atualizado ou encontrado; **duplicado com IGNORAR não toca
  no existente e não cria negócio**). Destino: colunas de funil e etapa > só funil na coluna
  (etapa de entrada, a primeira aberta, como na criação manual) > só etapa na coluna (procura
  no funil do cartão) > funil e etapa do cartão > nada: sem negócio. Vínculo pelo nome
  normalizado. Funil ou etapa inexistente, arquivado, sem permissão (a mesma da criação manual:
  nível `MEMBRO` ou mais no funil, R5.12 — `VER` não cria) ou etapa de perda: o contato importa
  e a linha leva o aviso `Negócio não criado: …` no `motivo`; ao definir o cartão, funil
  inexistente ou que a pessoa não vê é 404 (sem nome, R5.9 — ajuste de 2026-11-10), funil
  arquivado e etapa inválida são 422 (R5.1, R5.4, R5.5), funil que ela vê mas em que não cria
  é 403 (`R5.12`) e valor que não é número ≥ 0 é 400. A criação usa `NegociosService.criarAutomatico` (origem `IMPORTACAO`,
  título coluna > cartão > nome do contato, valor e valor recorrente coluna > cartão): R5.6
  vale (contato com negócio aberto no funil ganha reconversão, contada em
  `negociosReconvertidos`; senão `negociosCriados`). **Responsável** do negócio (e do contato
  criado): coluna `responsavel` (usuário ativo por e-mail exato ou nome normalizado único, ao
  alcance de quem importa e que atue na área do funil) > estratégia da importação (pessoa
  fixa; rodízio da área do funil; quem importou); coluna que não serve usa a estratégia e
  avisa. Se a pessoa fixa (ou quem importou) não atua na área do funil, o negócio vai direto
  para o líder da área (R5.8), sem aviso no log técnico a cada linha. Contato que já existia
  nunca troca de responsável. **Transação:** contato, negócio e
  linha são gravados juntos; se o negócio falhar por erro inesperado, a linha inteira é
  desfeita e vira erro ("Negócio não criado: … A linha inteira foi desfeita."). **Notificação:**
  a importação não notifica por negócio; ao concluir, cada responsável (menos quem importou)
  recebe **uma** notificação `negocio.atribuido` ("Você recebeu N negócios da importação
  <nome>"). Eventos de domínio, auditoria, automações e passagens seguem por negócio.
- **R16.13** **Sem cabeçalho e DDI padrão:** `leitura.semCabecalho` faz as colunas serem
  "Coluna 1"…"Coluna N" (N = a maior largura entre as primeiras 50 linhas), a linha 1 ser dado
  (o `numero` continua sendo a linha do arquivo) e o mapeamento sugerido ficar vazio.
  `ddiPadrao` (1 a 3 dígitos, padrão `55`) vai no telefone sem `+`/`00` que ainda não começa
  com ele; com `55` vale a regra brasileira de R4.1, sem mudança. O relatório XLSX, a
  auditoria (`importacao.concluida`) e o evento de domínio levam `filtradas`, `negociosCriados`
  e `negociosReconvertidos`.
- **R16.14** **Exportação do Clint e negócio fechado (só contatos):** campos novos do grupo
  "Negócio" — `negocio.status` (`aberto`/`em aberto`/`open`/`em andamento` → ABERTO;
  `ganho`/`won`/`vendido` → GANHO; `perdido`/`lost`/`perda` → PERDIDO; sem acento, caixa nem
  espaços extras; vazio → ABERTO; outro valor → ABERTO com o aviso `Status "X" desconhecido: o
  negócio entrou aberto.`), `negocio.motivoPerda`, `negocio.ganhoEm`, `negocio.perdidoEm`,
  `negocio.criadoEm` e `negocio.idExterno`. Sinônimos do Clint: `origin` → funil, `stage` →
  etapa, `value` → valor, `user_email` → responsável, `deal_name` → título, `complete_phone` →
  telefone (vence `phone`; o `ddi` e o `phone` ficam sem campo), `organization_name`,
  `role`, `created_at`, `won_at`, `lost_at`, `lost_status`, `id`; a coluna `origem` (campo de
  formulário) não é funil. A sugestão nunca liga duas colunas ao mesmo campo e, havendo mais de
  uma coluna possível, vale a de sinônimo mais à frente na lista do campo (a primeira do
  arquivo no empate). **Formato detectado:** quando o cabeçalho tem `origin`, `stage`, `status`
  e `user_email`, a prévia (`previa.formatoOrigem`) e o rascunho (`formatoOrigem`) trazem
  `CLINT`; senão `null`. **Datas:** `dd/mm/aaaa`, `dd/mm/aaaa hh:mm[:ss]`,
  `aaaa-mm-dd[Thh:mm[:ss]]` e número de série do Excel (XLSX com hora vem como
  `aaaa-mm-ddThh:mm:ss`), no horário de America/Sao_Paulo; inválida ou no futuro vira aviso na
  linha e o campo é ignorado. **Negócio fechado:** ganho ou perdido nasce **já fechado**, direto
  na etapa de ganho / de perda do funil (a etapa da coluna não é destino; vai na auditoria
  `negocio.criado` como `etapaOriginalNaPlanilha`); sem etapa de ganho/perda no funil, aviso
  `Negócio não criado: …`. `ganhoEm`/`perdidoEm` = coluna > `criadoEm` da coluna > agora;
  motivo da perda = coluna > "Importado como perdido". Linha fechada **nunca** reconverte
  (R5.6), **não dispara passagens** (R5.7) e não entra na notificação de negócios recebidos;
  eventos de domínio e auditoria seguem como hoje. `negocio.criadoEm` da coluna grava
  `criadoEm`, `etapaDesde` e a data da movimentação de entrada. **ID externo:** coluna
  `negocios.id_externo` com índice único parcial (não nulo e não excluído); a reconversão que
  cai num negócio aberto sem ID passa a guardá-lo. Linha com `idExterno` que já existe **não
  cria outro negócio**: aplica a opção de duplicados ao negócio — IGNORAR: nada (linha
  ignorada); ATUALIZAR_VAZIOS: só preenche valor (se zero), título, responsável e motivo
  vazios; SOBRESCREVER: troca esses campos e, se a etapa de destino mudou, move pelo motor de
  negócios (histórico, auditoria e eventos, sem passagens; reabrir segue R5.5 e, sem permissão,
  avisa; outro funil não move e avisa). Conta em `negociosAtualizados` (progresso, relatório
  XLSX, auditoria `importacao.concluida` e evento) quando algo mudou.
- **R16.15** **Conferência de funis e etapas:** `GET /importacoes/:id/funis-da-planilha`
  (rascunho; mesma permissão da prévia) usa mapeamento, filtro, cartão e traduções salvos e
  devolve `{ funis: [{ valor, linhas, porStatus, funil, como, problema, etapas: [{ valor,
  linhas, etapa, como, problema }] }], semFunil }`. `como`: `NOME` ou `TRADUCAO`; `problema`
  do funil: `NAO_ENCONTRADO`, `ARQUIVADO`, `SEM_PERMISSAO`; da etapa (só linhas abertas):
  `NAO_ENCONTRADA`, `ETAPA_DE_PERDA`. Só vale para contatos (outros tipos: lista vazia).
  **Ajuste dos setores (2026-11-10, R5.9):** funil que a pessoa não vê é tratado como
  **inexistente** — na conferência vem `NAO_ENCONTRADO`, sem id, nome nem etapas; no
  processamento a linha avisa "funil não encontrado". Funil que ela vê mas em que não cria
  (`VER`) continua `SEM_PERMISSAO`. Vale o acesso do **início** de cada execução (o job da
  importação guarda os acessos durante a execução; uma mudança no meio vale na próxima).
- **R16.16** **Traduções:** o rascunho (PATCH) e os modelos aceitam `traducaoFunis:
  { [valor]: funilId }` e `traducaoEtapas: { [funilId]: { [valor]: etapaId } }` (chaves
  normalizadas na gravação; o objeto enviado substitui o anterior e `{}` limpa). O
  processamento aplica a tradução antes da busca pelo nome. Gravação: forma errada 400; só
  contatos 400; funil inexistente **ou que a pessoa não vê** 404 "Funil não encontrado." (sem
  nome; ajuste de 2026-11-10, R5.9 — o mesmo vale para o funil do cartão "Negócio para
  todos", R16.12); arquivado 422 (R5.1); funil que ela vê mas em que não cria (`VER`) 403
  (R5.12); etapa de outro funil 422 (R5.4); etapa de perda 422 (R5.5). Tradução que deixou
  de existir depois (ou veio de um modelo) vira aviso na linha, como o funil não encontrado.
  Aplicar um modelo copia as traduções dele.
- **R16.17** **Planilha modelo e relatório:** a planilha modelo (R16.10) traz as colunas novas
  do grupo "Negócio" e o relatório XLSX traz "Negócios atualizados".

## 22. Disparos (R17)

Campanhas de WhatsApp e e-mail para um público de contatos, com ritmo anti-banimento.

- **R17.1** **Permissões:** Admin, C-level, líderes e membros de Marketing, Comercial e
  CS usam. Membro vê e gerencia só as **próprias** campanhas; líder, as da área (e as
  próprias); Admin e C-level, todas. A diretoria escolhe a área da campanha (ou nenhuma).
- **R17.2** **Público:** um **segmento** (filtros em JSON sobre contatos: etiquetas,
  origem, responsável, funil/etapa, datas, campos personalizados…) ou uma **lista
  importada** (quem a importação R16 criou ou atualizou). Sempre **excluídos**: quem fez
  opt-out (R4.6), quem não tem o canal (telefone para WhatsApp, e-mail para e-mail) e
  duplicados. O número que o gateway diz não ter WhatsApp vira `INVALIDO` (com cache) e
  **não consome o ritmo**. Opt-out depois da montagem do público também não recebe.
  **U4:** a lista importada só vale se a importação for de quem monta o público (a diretoria usa qualquer uma;
  outra pessoa, 404); nas condições de negócio do segmento, quem é só MEMBRO no funil conta apenas os negócios
  que são seus ou sem responsável (R5.9/R5.12); modelo de mensagem usado na campanha, ou na automação (pelo acesso
  de quem a criou), precisa ser visível a essa pessoa (modelo de outro setor: "não encontrado").
- **R17.3** **Mensagem:** texto com variáveis (`{{contato.primeiro_nome}}`…), valor
  padrão e variações (`{a|b|c}`, sorteadas de forma reprodutível por destinatário);
  variável desconhecida, ritmo invertido, janela ou canal inválidos são recusados. Mídia
  só do contexto `CAMPANHA`. Há prévia por contato, **envio de teste** ao próprio número,
  modelos salvos (por área; edita quem criou, o líder da área e a diretoria), duplicar
  campanha e uma configuração padrão com a estimativa de duração.
- **R17.4** **Envio:** **um destinatário por vez**, com intervalo aleatório entre o
  mínimo e o máximo da campanha — nunca menor que o do número (R13) —, lote com pausa e
  "digitando…". O **limite diário e o aquecimento** do número (R13.7) valem: atingido o
  limite, a campanha espera o dia seguinte. Com vários números, o rodízio alterna a cada
  envio. Pausar e retomar (ou "Reenviar falhas") **não antecipa** o próximo envio: vale o
  que o ritmo e a pausa do lote já tinham marcado. A mensagem é criada **na conversa do contato** pelo mesmo caminho do
  Atendimento (fila de envio → adaptador do canal → gateway), com autor `AUTOMACAO`
  (ator = a campanha). **Conversa:** a em aberto do contato no canal; senão a última que
  nunca recebeu mensagem do contato; senão uma nova **já `RESOLVIDA`**, para não encher a
  caixa de entrada com conversas sem resposta — quando o contato responde, o Atendimento
  abre uma conversa nova e a distribui pela fila (R12).
- **R17.5** **Pausa automática:** número desconectado faz a campanha esperar; ao atingir
  as falhas seguidas configuradas (`pausarAposFalhas`) ela **pausa sozinha** e avisa o
  criador (`campanha.pausada`). "Reenviar falhas" devolve os destinatários que falharam
  à fila.
- **R17.6** **Janela de envio:** dias e horas permitidos (fuso `America/Sao_Paulo`, mesmo
  formato do horário de atendimento): fora dela nada sai e a campanha espera a abertura.
- **R17.7** **Ciclo de vida:** rascunho → (aguardando aprovação) → agendada → em
  andamento ⇄ pausada → concluída ou cancelada. Transições inválidas dão 422. A
  **agendada** começa na hora marcada (varredura a cada minuto). Depois de um reinício, a
  varredura religa a campanha que perdeu o job de envio, sem duplicar o ritmo. A
  conclusão avisa o criador e publica `campanha.concluida`.
- **R17.8** **E-mail:** o assunto (com variáveis) vai na conversa do contato. O primeiro
  contato de uma campanha sai com o assunto **sem o prefixo "Re:"**; respostas depois que
  o contato escreveu voltam a usar "Re:" (R14.6).
- **R17.9** **Respostas e saída:** a mensagem do contato **até 7 dias depois do envio**
  marca o destinatário como "respondeu" (uma vez) e publica `campanha.respondida`; ela já
  está no Atendimento, como qualquer outra. A **palavra de saída** (`SAIR`, `PARAR`,
  `CANCELAR`, configuráveis; a mensagem inteira, sem acento nem caixa — "não quero
  cancelar" não conta) **até 30 dias depois do envio** aplica o opt-out (R4.6), auditado
  com ator `AUTOMACAO` (descrição = a campanha), tira os envios pendentes do contato de
  todas as campanhas e responde a confirmação (configurável) uma única vez.
- **R17.10** **Aprovação (opcional):** com `aprovacaoDoLider` ligada, a campanha de membro
  espera o líder da área, o C-level ou o Admin; reprovar volta a rascunho; aprovar a
  inicia. Líder e diretoria começam sem aprovação. Cada passo notifica (`campanha.aprovacao_pedida`,
  `aprovada`, `reprovada`).
- **R17.11** **Relatório e exportação:** enviados, entregues, lidos, respondidos, falhas,
  inválidos, excluídos e opt-outs, taxas, por número, ao longo do tempo e motivos de
  falha. Exporta em **XLSX** ou **CSV** (separador `;`, com BOM para o Excel e proteção
  contra fórmulas); baixa quem enviou, quem vê a campanha (líder) e a diretoria. O
  progresso ao vivo vai pelo evento `campanha.progresso`.

## 23. Chatbot (R18)

Fluxos em passos que atendem a conversa antes (ou no lugar) do atendimento humano, sobre
o executor de passos compartilhado.

- **R18.1** **Gatilhos:** `NOVA_CONVERSA`, `PALAVRA_CHAVE` (palavra ou expressão inteira,
  sem acento nem caixa), `FORA_DO_HORARIO` (só com o canal fechado) e `SEMPRE` — os três
  sem palavra-chave só começam quando **nenhum fluxo rodou ainda** na conversa. O fluxo
  pode restringir canais. Vários fluxos: vence a **prioridade**; no empate, o gatilho mais
  específico e depois o mais antigo. Uma execução por conversa.
- **R18.2** **Passos:** mensagem, pergunta com opções (numeradas no WhatsApp e e-mail,
  botões no chat do site), pergunta aberta (validação de e-mail, telefone, número, data;
  salva em variável ou campo do contato), condição (variável, campo, horário, etiqueta,
  canal → ramos e "senão"), ações (etiquetar, definir campo, mover de fila, atribuir,
  criar negócio, criar atividade, chamar webhook de saída), aguardar, transferir e
  encerrar. O rascunho aceita configuração incompleta; a **publicação** aponta cada
  problema (até 150 passos por fluxo).
- **R18.3** **Perguntas:** resposta inválida repete a pergunta até o limite de tentativas
  (3 por padrão, até 10); estourado o limite, o fluxo encerra (`respostas_invalidas`).
- **R18.4** **Ações e transferência:** as ações passam pelos **mesmos serviços** das
  ações humanas (R4, R5, R6, R12) e são auditadas com ator `AUTOMACAO` (descrição = o
  fluxo). Webhook para rede interna é bloqueado como nos webhooks de saída (R9) e o fluxo
  segue. **Transferir** deixa o **resumo das respostas como nota interna**, move a
  conversa de fila, atribui pela mesma distribuição do Atendimento, notifica o responsável
  e publica `chatbot.transferida`. As mensagens do bot têm autor `BOT`.
- **R18.5** **Tempo sem resposta:** por pergunta, um lembrete após X minutos e/ou o
  encerramento (ramo `sem_resposta`), até 7 dias.
- **R18.6** **Permissões:** Admin e C-level gerenciam todos os fluxos; o líder cria e
  gerencia os da própria área e vê, só para leitura, os das outras e os sem área; membro
  não acessa (403). O líder só liga o fluxo a canais cuja fila padrão é da área dele
  (nunca "todos os canais", 400); Admin e C-level escolhem livremente. Os seletores de
  canais e filas vêm de `GET /disparos/canais`, `/chatbot/opcoes` e `/automacoes/opcoes`
  (permissão de cada módulo, sem passar pelo Atendimento). O construtor de segmentos
  só aceita funis, etapas e área de negócio que a pessoa vê (R5.9, 400). **Ajuste
  (2026-11-10):** o passo "Criar negócio" (em qualquer ramo) só aceita funil e etapa em que
  **quem salva ou publica** o fluxo cria negócios — ao criar o fluxo com a definição, ao salvar
  o rascunho e ao publicar: funil que a pessoa não vê → 422 `R5.9`; visto mas sem criar
  (`VER`) → 422 `R5.12`; `detalhes.passos` traz os ids dos passos, sem nomes. Sem funil nem
  etapa, o passo usa o funil-base da fila na hora (não há o que conferir). **Ajuste U4 (2026-11-12):**
  quem não é da diretoria, ao **duplicar**, leva para a cópia só os canais da própria área, e ao **publicar** e
  **ativar** os canais gravados são conferidos de novo (um fluxo de outra área ou sem canais não passa pelo
  líder); as **execuções** do fluxo (conversas de quem falou com o bot) só aparecem para a diretoria e para o
  líder da área do fluxo (403 para os demais, que continuam lendo o fluxo); a mídia dos passos (`arquivoId`) precisa
  ser arquivo de contexto `CAMPANHA` que quem salva ou publica pode ler (400) e o envio só usa arquivo desse contexto.
- **R18.7** **Versões:** publicar cria uma **versão imutável**; editar muda só o
  rascunho; a conversa em andamento termina na versão em que começou e a nova usa a
  publicada. Restaurar copia uma versão antiga para o rascunho; também há duplicar,
  ativar/desativar e excluir (cancela as execuções em andamento).
- **R18.8** **Humano assume, bot sai:** o atendente que responde, assume, transfere ou
  resolve a conversa **cancela** o fluxo em andamento; conversa em que o atendente já
  atuou não inicia fluxo; a resposta do contato depois já não é lida pelo bot.
- **R18.9** **Simulador:** roda o rascunho no editor sem efeitos reais (transcrição,
  opções, silêncio, resumo da transferência, "fora do horário"); recusa fluxo com
  problemas; encerrar a simulação a cancela.
- **R18.10** **Chat do site:** as opções de uma pergunta chegam ao widget como `botoes`
  na mensagem pública e aparecem como botões (só na última mensagem da conversa); o
  clique envia o texto da opção como resposta do visitante.
- **Comportamento conhecido (2026-10-30):** a conversa nova é **distribuída pela fila
  antes de o bot entrar** (R12.4), então um atendente pode ser notificado e ter a
  conversa atribuída enquanto o bot ainda conversa; assim que o atendente responde ou
  assume, o bot sai (R18.8). Fazer o bot atender sem responsável e distribuir só na
  transferência exige saber, na chegada, se algum fluxo vai atender (senão a conversa
  fica sem dono): ficou para a próxima fase.

## 24. Automações e cadências (R19)

- **R19.1** **Permissões:** Admin e C-level veem e gerenciam todas (inclusive as sem
  área); o líder, as da própria área; membro não usa (403).
- **R19.2** **Gatilhos:** eventos de domínio — contato criado/atualizado, negócio
  criado/movido para a etapa (com filtro de funil e etapa)/ganho/perdido, atividade
  criada, conversa nova/resolvida, mensagem recebida contendo palavra, satisfação
  recebida, campanha respondida — e gatilhos de **agenda**: *data relativa* ("N dias
  antes/depois" de um campo de data do contato, negócio ou personalizado), *recorrência*
  (dispara para o público a cada ocorrência), *negócio parado* na etapa acima do prazo e
  *atividade atrasada* (varredura a cada 5 minutos, uma vez por permanência/atraso).
  Gatilho, filtro e passo inválidos são recusados (400).
- **R19.3** **Condições:** segmento (R17.2) sobre a entidade do gatilho e horário
  permitido (fora dele, as ações esperam a próxima abertura). As condições de negócio contam
  os funis que quem criou a automação vê na hora (R5.14). Na automação de **atividade**, o
  alcance é a área do responsável da atividade e o negócio ligado a ela não é conferido contra
  os funis que quem criou vê (limite conhecido, de 2026-11-10).
- **R19.4** **Ações:** WhatsApp por modelo, e-mail, atividade, mover etapa, atribuir
  (rodízio), etiquetar, criar negócio em outro funil, notificar usuário, chamar webhook
  de saída (`automacao.acionada`, uma entrega por execução), iniciar fluxo do chatbot e
  condição; **aguardar** X tempo entre ações forma a *cadência*. Toda ação passa pelos
  mesmos serviços e regras das ações humanas e é **auditada com ator `AUTOMACAO`**
  (descrição = nome da automação).
- **R19.5** **Parada:** critérios por automação — *respondeu* (mensagem recebida ou
  campanha respondida), *ganhou*, *perdeu* e *saiu do segmento* (conferido ao acordar). A
  execução em espera é cancelada.
- **R19.6** **Limite por entidade:** *uma vez*, *uma vez por período* (N dias) ou
  *sempre*; vale por entidade (contato, negócio…), não global. A reentrega do mesmo
  evento nunca duplica a execução.
- **R19.7** **Laços:** o evento gerado por uma automação pode disparar outras, mas a
  cadeia tem profundidade máxima de **5** e a mesma automação aparece no máximo **3**
  vezes; além disso a execução não inicia (registrado no log técnico). Uma execução faz no
  máximo 1.000 passos (proteção contra laço interno).
- **R19.8** **Histórico, erro e teste:** cada execução guarda o resultado de cada passo.
  Passo com erro **falha a execução**; reexecutar o passo conclui. Dá para cancelar uma
  execução em espera. O **modo teste** roda a automação sobre uma entidade escolhida,
  **sem efeitos externos** (mensagens e webhooks simulados, esperas puladas) e não conta
  como execução real nem no limite R19.6; informa quando a entidade não atenderia às
  condições. A lista mostra a **"última vez"** de qualquer execução real (nas de
  varredura, o marco da janela).
- **R19.9** **Marketing e opt-out:** automação marcada como de marketing deixa de fora
  quem tem opt-out (R4.6), inclusive no meio de uma cadência; as demais atendem também
  quem fez opt-out.
- **R19.10** **Ciclo de vida:** nasce **pausada**; ativar sem ações dá 422 com as
  pendências. Editar muda a versão, e a execução em andamento segue na versão em que
  começou. Pausar impede novas execuções e suspende as em andamento até reativar;
  duplicar cria cópia pausada; excluir cancela as execuções em andamento. Há quatro
  **modelos prontos** (boas-vindas ao lead, follow-up de proposta, lembrete de renovação,
  reativação), sempre criados pausados. Criação, ativação e exclusão são auditadas.

## 25. Matriz de acesso (Fase 2 — Onda B)

| Recurso | Admin | C-level | Líder | Membro |
| --- | --- | --- | --- | --- |
| Importar contatos e empresas (R16) | ✓ | ✓ | ✓ | — |
| Ver o histórico e baixar importações | todas | todas | as próprias | — |
| Campanhas (R17) | todas | todas | as do setor e as suas | as suas |
| Aprovar campanha | ✓ | ✓ | do setor | — |
| Configuração dos disparos (aprovação, palavras de saída) | ✓ | ✓ | — | — |
| Chatbot (R18) | todos | todos | os do setor (lê os demais) | — |
| Automações (R19) | todas | todas | as do setor | — |

Marketing usa Disparos, mas não o Atendimento (R12); o líder de Marketing importa,
cria campanhas e automações do próprio setor. Setores criados (R1.6) seguem as colunas
Líder e Membro como qualquer setor.

## 26. Cenários de aceitação (Fase 2 — Onda B)

Continuam a numeração da seção 20; cada um tem teste automatizado ("cenário N" no nome
do teste) contra um Postgres real.

34. Só Admin, C-level e líderes importam; membro recebe 403 (R16.1).
35. O rascunho traz colunas, prévia e mapeamento sugerido; o mapeamento é conferido e
    modelos salvos se aplicam a outro arquivo (R16.2, R16.3).
36. Importar contatos: deduplicação, normalização, origem `IMPORTACAO`, etiquetas,
    progresso ao vivo, relatório XLSX, auditoria do resumo e de cada contato (R16.4, R16.8).
37. Duplicados: ignorar não toca no existente, sobrescrever troca os valores, atualizar
    vazios só completa (R16.5).
38. Responsável fixo, rodízio da área ou quem importou (R16.6).
39. Cancelar antes de processar não importa nada (R16.7).
40. A planilha e o relatório só são baixados por quem importou, Admin e C-level (R16.9).
41. Visibilidade das campanhas: membro as suas, líder as da área, diretoria todas (R17.1).
42. A prévia do público exclui opt-out e conta quem não tem telefone (R17.2).
43. Envio um a um no ritmo, na conversa do contato, com autor `AUTOMACAO`; conversa nova
    nasce `RESOLVIDA` (R17.4).
44. Fora da janela de envio nada sai; a campanha espera a abertura (R17.6).
45. Limite diário do número atingido: espera o dia seguinte (R17.4, R13.7).
46. Falhas seguidas pausam a campanha; reenviar falhas devolve à fila (R17.5).
47. A resposta cai no Atendimento e marca "respondeu" uma única vez (R17.9).
48. "SAIR" aplica o opt-out, tira os pendentes, confirma e audita como `AUTOMACAO` (R17.9).
49. Resposta depois de 7 dias do envio não conta (R17.9).
50. A saída vale até 30 dias; depois disso não é aplicada (R17.9).
51. Com aprovação ligada, a campanha do membro espera o líder; reprovar volta a rascunho
    (R17.10).
52. Exportação em XLSX e CSV (`;`, BOM, sem fórmulas); só quem vê baixa (R17.11).
53. Gatilho por palavra-chave, prioridade e canal restrito escolhem o fluxo (R18.1).
54. O rascunho aceita configuração incompleta; a publicação aponta cada problema (R18.2).
55. Pergunta, resposta inválida, ação e transferência com resumo em nota interna; mensagens
    `BOT`; auditoria `AUTOMACAO` (R18.2 a R18.4).
56. Sem resposta: lembrete e depois encerramento (R18.5).
57. Membro não acessa o chatbot; líder só gerencia a própria área (R18.6).
58. Publicar cria versões imutáveis; editar não muda a conversa em andamento (R18.7).
59. O atendente que responde cancela o fluxo (R18.8).
60. O simulador roda o rascunho sem efeitos reais (R18.9).
61. Membro não usa automações; líder só as da área (R19.1).
62. Contato novo dispara a automação; ação com ator `AUTOMACAO`; "última vez" na lista
    (R19.2, R19.4, R19.8).
63. Cadência: ações intercaladas por esperas (R19.4).
64. A resposta do contato cancela a execução em espera (R19.5).
65. Limite "uma vez por período" volta a valer depois do período (R19.6).
66. Automação que dispara a si mesma para na terceira vez (R19.7).
67. Modo teste simula as ações sem efeito e não conta como execução (R19.8).
68. Opt-out fica de fora das automações de marketing, também no meio da cadência (R19.9).
69. Data relativa dispara na hora marcada, uma vez (R19.2).
70. As opções do chatbot chegam ao chat do site como botões (R18.10).

## 27. BI e métricas (R20)

- **R20.1** **Painéis e acesso:** `marketing`, `comercial`, `cs`, `atendimento` e `financeiro`
  (`GET /bi/paineis` devolve as abas do papel; `GET /bi/:painel` os números). Admin e C-level
  veem todos; as pessoas de área veem o painel da própria área e o do Atendimento (exceto
  Marketing, que não usa o Atendimento, R12). O painel Financeiro é de Admin, C-level e CS
  (R22.1). Painel que o papel não vê dá 403; painel desconhecido, 400.
- **R20.2** **Visibilidade (R1):** nenhum número revela o que a pessoa não veria na lista
  correspondente. Os recortes de SQL espelham as funções das listas — negócios como no
  kanban (R5.9), atividades, conversas (R12.2), campanhas, contratos e parcelas (R22.1) — e
  cada teste confere o número do BI contra a lista. Membro: só o que é dele (e o sem
  responsável, como no kanban) nos funis `SETOR` do seu setor; líder: a área (inclusive os
  funis restritos); diretoria: tudo. **O BI continua pelo setor da pessoa:** acessos extras a
  funis (R5.11), inclusive o de um membro na lista de um funil restrito, **não** ampliam o BI.
- **R20.3** **Filtros comuns:** período (`de` e `ate`; padrão, os últimos 30 dias; máximo de
  366), `area`, `equipeId`, `pessoaId`, `funilId`, `canalId` e `filaId` (cada painel aceita os
  que fazem sentido). Filtro fora do alcance do usuário (área de outro, equipe de outra área,
  pessoa de outra área) é recusado e funil de outra área dá 404 — o filtro nunca amplia a
  visibilidade. Funil do setor que a pessoa **não vê** (R5.9, ex.: um `RESTRITA` para o membro
  fora da lista) também dá 404 "Funil não encontrado.", sem nome nem etapas (ajuste de
  2026-11-10). Agrupamentos por dia e por hora usam o fuso de São Paulo.
- **R20.4** **Comparação:** os cartões trazem o valor do período, o valor do **período anterior
  de mesma duração** e a variação. Indicadores "de agora" (carteira, renovações próximas, MRR
  atual, abertos) não têm comparação.
- **R20.5** **Conteúdo dos painéis:** *Marketing* — leads por origem, UTM e dia, passagens
  para o Comercial (taxa e tempo até a passagem) e campanhas (enviados, entregues, lidos,
  respondidos e opt-outs, pela data de cada evento). *Comercial* — funil por etapa
  (quantidade e valor), valor em aberto e ponderado (valor × probabilidade da etapa), taxa de
  ganho, ciclo médio, motivos de perda, ranking por vendedor e atividades feitas e atrasadas.
  *CS* — carteira, recorrente, onboarding por etapa, renovações por faixa, renovados e
  cancelados, satisfação (só das filas de CS) e risco de churn (R23.4). *Atendimento* — volume
  por canal e por hora, primeira resposta, tempo de atendimento, SLA cumprido, CSAT, por
  atendente e por fila. *Financeiro* — MRR, inadimplência por faixa e previsto × realizado
  (R23).
- **R20.6** **Cache:** resposta guardada por **30 segundos** por pessoa e filtro (no máximo
  300 entradas); `Cache-Control: no-cache` recalcula. Não há invalidação por evento: o número
  pode atrasar até 30 s — também depois de uma mudança de visibilidade ou de acessos (R5.9,
  R5.11), que só vale no BI quando a entrada guardada expira.
- **R20.7** **Exportação:** `POST /bi/:painel/exportar` com os mesmos filtros devolve CSV
  (`;`, BOM, sem fórmulas) ou XLSX (uma aba por tabela) com os mesmos números do painel, de
  quem exporta. Tabela desconhecida, formato inválido ou painel proibido são recusados. A
  exportação é auditada (`bi.exportado`).
- **R20.8** **Cliques (front):** o clique num gráfico abre a lista filtrada que sustenta o
  número — etapa leva a `/funis/<área>?etapaId=…` (o quadro mostra só aquela etapa), canal e fila
  levam a `/atendimento?canalId=…`/`?filaId=…` (a caixa de entrada abre filtrada), pessoa
  filtra o próprio painel, negócio e contato abrem o detalhe.

## 28. Análise do BI por IA (R21)

- **R21.1** **Quem usa:** só o **Admin**; os demais papéis recebem 403 e o front nem mostra
  o botão. Sem sessão, 401.
- **R21.2** **Entrada:** apenas os **números agregados** do painel e dos filtros atuais — as
  mesmas tabelas do BI, com no máximo 60 linhas cada. Nenhum dado pessoal de contato (nome,
  e-mail, telefone) vai ao modelo: listas nominais (risco de churn, renovações) são agregadas
  antes. A análise respeita os filtros validados como no R20.3 (filtro inválido é 400
  antes de abrir o fluxo).
- **R21.3** **Resposta:** em streaming (`text/event-stream`, eventos `inicio`, `fase`,
  `parcial`, `nova_tentativa`, `concluido` e `erro`), estruturada por JSON Schema — resumo,
  destaques, riscos e ações recomendadas. Cada ação traz um link para a lista filtrada que a
  sustenta; links inventados pelo modelo viram o painel correspondente (só rotas do catálogo
  valem).
- **R21.4** **Modelo e robustez:** `claude-opus-5-5` pela SDK oficial, raciocínio adaptativo,
  prompt de sistema com cache, tempo máximo de 120 s por tentativa e **uma nova tentativa**
  (o parcial da primeira é descartado). Erro ou tempo esgotado na segunda: evento `erro`,
  análise `FALHOU`, auditada, e **não conta** no limite diário.
- **R21.5** **Perguntas de acompanhamento:** até **5** por análise, de até 1.000 caracteres,
  que continuam a mesma conversa (aproveitando o cache) e somam os tokens.
- **R21.6** **Limite diário:** padrão de 20 análises por dia (fuso de São Paulo, somando os
  Admins), configurável de 0 a 1.000 pelo Admin (0 desliga; mudança auditada em
  `bi.analise_ia_configurada`). Passou do limite: 429 com `Retry-After`.
- **R21.7** **Chave:** `ANTHROPIC_API_KEY` só no servidor — nunca devolvida nem registrada
  em log. Sem chave, `GET /bi/analise/estado` explica como configurar e a análise é 503, sem
  chamar a Anthropic. `ANTHROPIC_BASE_URL` existe para testes (API falsa).
- **R21.8** **Histórico e auditoria:** cada análise e pergunta guarda quem pediu, filtros, a
  entrada enviada, o resultado e os tokens; o Admin consulta o histórico
  (`GET /bi/analise/historico`). Auditoria: `bi.analise_ia_concluida`, `bi.analise_ia_falhou`,
  `bi.analise_ia_pergunta_respondida` e `bi.analise_ia_pergunta_falhou`.

## 29. Contratos e parcelas (R22)

- **R22.1** **Acesso:** Admin, C-level e Líder de CS gerenciam tudo; membro de CS vê e atua
  nos clientes da **própria carteira** (responsável de CS) e nos sem responsável; Comercial
  vê, **só leitura**, os contratos dos negócios que ganhou; Marketing não acessa (403). O BI
  não mostra contrato nem título que a lista não mostra.
- **R22.2** **Contrato:** cliente (empresa e/ou contato), negócio ganho de origem (negócio
  aberto é recusado), produto, valor, periodicidade (mensal, anual, cobrança única…), início,
  fim, renovação automática, responsável de CS e status (`ATIVO`, `SUSPENSO`, `CANCELADO`,
  `ENCERRADO`). Criar gera as parcelas (no máximo 120 de uma vez) e o movimento **novo** do
  MRR. O contrato anual rende 1/12 do valor ao mês; a cobrança única não entra no MRR.
  Suspender, reativar e cancelar são auditados; cancelar cancela as parcelas que ainda não
  venceram. Contrato ativo com o fim passado é **encerrado** (churn) ou, com renovação
  automática, estendido com novas parcelas.
- **R22.3** **Parcela (título):** número único, vencimento, valor, status (`ABERTO`, `PAGO`,
  `ATRASADO`, `CANCELADO`, `RENEGOCIADO`), link do boleto, link de pagamento, Pix, data e
  forma de pagamento. Pode ser manual (exige cliente: contrato, contato ou empresa). Depois de
  paga, não se edita. **Renegociar** marca a parcela como `RENEGOCIADO` e cria outra, com a
  régua do zero. Mudar o vencimento reinicia a régua (R24.3).
- **R22.4** **Baixa manual:** marca como paga com data e forma de pagamento, audita
  (`parcela.baixada`), publica o evento `parcela.paga` e encerra a régua do título (R24.6). A
  segunda baixa é recusada.
- **R22.5** **Importação de parcelas** (tipo `PARCELAS`, a importação da Onda B): colunas
  sugeridas pelo nome; cria clientes que não existem; **reimportar atualiza pelo número**, dá
  baixa nos pagos e reinicia a régua de quem teve o vencimento alterado; coluna ausente ou
  célula vazia **não apaga** dado; "ignorar duplicados" não toca nos existentes; erros por
  linha vão ao relatório. Só quem gerencia o Financeiro importa.
- **R22.6** **Sugestão ao ganhar:** quando um negócio é ganho, o responsável recebe uma
  notificação (`contrato.sugerido`) e a tela de contrato abre pré-preenchida com cliente,
  produto e valor do negócio. **Ajuste dos setores (2026-11-10, R5.9):** a notificação (ao
  responsável e aos líderes de CS), a lista de negócios ganhos sem contrato
  (`GET /financeiro/negocios/sem-contrato`) e a sugestão (`GET /financeiro/negocios/:id/
  sugestao-de-contrato`, e o `negocioId` ao criar o contrato) só incluem negócios de funis
  que **o destinatário/usuário vê** (`funisAcessiveis`); fora disso, 404. Ex.: o Líder de CS só
  recebe a sugestão dos ganhos do Comercial se o CS tiver acesso ao funil (R5.11, "Só ver"
  basta). Dentro dos funis que vê, o resto da R22.1 continua (gestor vê todos; membro de CS, os
  da carteira). Contratos e parcelas já criados seguem a R22.1. **U4:** o membro de CS só liga contrato ou título
  a cliente (empresa ou contato) da própria carteira ou sem responsável; com `contratoId`, o cliente do título é o do
  contrato (404 nos demais). Na linha do tempo do contato (R3.5), quem não é da diretoria só vê eventos de
  contato, empresa, passagem, negócio, atividade, conversa (R12.2), ligação (R29.8), contrato e parcela (R22.1)
  e campanha (R17) pela visibilidade de cada módulo; configuração, integração, usuário e o resto não aparecem.
- **R22.7** **Atraso:** a parcela aberta vencida antes de hoje aparece como `ATRASADO` na
  hora da consulta; o job diário grava o status, audita (`parcela.atrasada`) e publica o evento
  `parcela.atrasada`.
- **R22.8** **Eventos de saída:** `contrato.criado`, `contrato.atualizado`,
  `contrato.cancelado`, `contrato.encerrado`, `contrato.reativado`, `parcela.paga` e
  `parcela.atrasada`.

## 30. MRR e inadimplência (R23)

- **R23.1** **MRR por mês:** receita recorrente mensal dos contratos ativos e suspensos, com
  os movimentos do mês — **novo** (contratos criados), **expansão** e **contração** (mudança
  de valor) e **churn** (cancelamento ou encerramento, em valor positivo) — e o MRR no fim de
  cada mês. Datas no fuso de São Paulo.
- **R23.2** **Inadimplência:** parcelas vencidas e não pagas por faixa de dias de atraso —
  0–30, 31–60, 61–90 e 90+ —, com valor, parcelas e clientes; a **taxa de inadimplência** é o
  valor em atraso sobre o valor a receber vencido ou a vencer.
- **R23.3** **Previsto × realizado:** por mês, o previsto (vencimentos do mês), o realizado
  (pago), o que segue em aberto e a taxa de realização.
- **R23.4** **Risco de churn:** pontuação por cliente (limitada a 100) somando **atraso**
  (1–30 dias: 20; 31–60: 35; mais de 60: 50), **satisfação baixa** (nota até 2: 30; nota 3:
  15) e **silêncio** (mais de 30 dias sem interação: 10; mais de 60: 20). Níveis: alto a partir
  de 60, médio a partir de 30, baixo abaixo disso. Aparece no painel de CS, no contato e no
  negócio de CS, respeitando a visibilidade (R22.1).
- **R23.5** Os indicadores respeitam a visibilidade do usuário (R22.1) e alimentam o painel
  Financeiro do BI (R20) e os cartões da tela inicial. São **agregados no banco** (`$queryRaw`
  com `GROUP BY`, sem carregar as linhas), com o mesmo filtro de visibilidade das listas
  escrito em SQL (`permissoes-financeiro-sql.ts`); o índice parcial `parcelas(pago_em) WHERE
  status = 'PAGO'` atende os recebimentos por data de pagamento.

## 31. Régua de cobrança (R24)

- **R24.1** **Etapas:** por marco em dias a partir do vencimento. Padrão: D-7, D-3, D0, D+3,
  D+5, D+7, D+15, D+30, D+45 e D+60, cada uma com canais (WhatsApp, e-mail, ligação), textos
  e roteiro de ligação **editáveis**. Variáveis do título aceitas: `titulo.numero`, `.valor`,
  `.vencimento`, `.dias_atraso`, `.descricao`, `.link_boleto`, `.link_pagamento`, `.pix`,
  `.promessa` e `contrato.produto`, além das do contato (R17). Marco repetido, variável
  inválida e membro de CS (que só vê) são recusados.
- **R24.2** **Execução:** diária, depois do horário configurado (padrão 09:00,
  America/Sao_Paulo; um cron confere a cada 15 minutos e roda uma vez por dia, respeitando
  "ativa") e sob demanda por **"Executar agora"** (só a gestão). Cada título recebe a etapa do
  dia no máximo uma vez. As ações usam o ator `AUTOMACAO` com descrição "Régua de cobrança".
- **R24.3** **Entrada atrasada e reinício:** quem entra na régua depois do marco recebe **só a
  etapa mais recente**; etapas além da **tolerância** (padrão 3 dias) são puladas
  (`regua.etapa_pulada`). Alterar o vencimento (manual ou por importação) reinicia a régua do
  título.
- **R24.4** **Envio:** WhatsApp pelo gateway (R13), com **fila própria** em paralelo às
  campanhas, número do financeiro opcional e intervalo entre mensagens configurável (padrão 20
  s); e-mail pelo SMTP (sem SMTP o envio falha e "Reenviar falhas" tenta de novo). A mensagem
  é registrada na conversa do contato. Pausar a régua segura os envios.
- **R24.5** **Ligação:** a etapa com ligação vira uma **atividade** (tipo ligação) para o
  responsável de CS e **segura as mensagens** da etapa até o resultado: *promessa de
  pagamento* com data (suspende a régua do título e envia a confirmação; se a data vence sem
  pagamento, avisa o responsável e a régua continua), *sem acordo* ou *não atendeu* (liberam a
  mensagem e o e-mail da etapa) e *já pagou* (dá baixa e encerra a régua). Ligação sem
  registro até o horário limite libera a mensagem (`regua.ligacao_expirada`).
- **R24.6** **Pagamento encerra a régua:** a baixa (manual, por importação ou "já pagou")
  cancela as mensagens, e-mails e ligações que ainda não saíram. Quando há algo a cancelar, a
  linha do tempo do título ganha uma entrada própria (`parcela.regua_encerrada`) além da baixa.
- **R24.7** **Opt-out e "não contatar":** o opt-out de marketing (R4.6) **não** bloqueia a
  cobrança, que é uma relação contratual; a marca **"não contatar por WhatsApp"** do contato
  (etiqueta `nao-contatar-whatsapp` ou campo personalizado `nao_contatar_whatsapp`) **é
  respeitada**: a régua não envia WhatsApp e segue por e-mail e ligação. No detalhe do contato,
  o bloco de privacidade tem o controle "Não contatar por WhatsApp", que liga e desliga a
  marca (desligar remove a etiqueta e o campo).
- **R24.8** **Respostas** do cliente caem no Atendimento, na mesma conversa.
- **R24.9** **Histórico e exportação:** linha do tempo por título (etapas, envios, ligações e
  alterações), envios do dia, execuções e exportação; cada etapa executada, pulada, reenviada,
  ligação registrada e promessa é auditada (`regua.*`).

## 32. Matriz de acesso (Fase 3 e 4 — Onda C)

| Recurso | Admin | C-level | Líder | Membro |
| --- | --- | --- | --- | --- |
| Painéis do BI (R20) | todos | todos | o do setor de base e o Atendimento (Marketing: não); setor criado: só Atendimento e SDR | o do setor de base e o Atendimento (Marketing: não), só o que é dele; setor criado: só Atendimento e SDR |
| Painel Financeiro do BI | ✓ | ✓ | só CS | só CS, a própria carteira |
| Exportar painel do BI | ✓ | ✓ | do que vê | do que vê |
| Análise por IA (R21) e histórico | ✓ | — | — | — |
| Contratos e parcelas (R22) | todos | todos | CS: todos; Comercial: só leitura dos que ganhou | CS: a própria carteira; Comercial: só leitura dos que ganhou |
| Importar parcelas | ✓ | ✓ | CS | — |
| Indicadores MRR e inadimplência (R23) | ✓ | ✓ | CS | CS (a própria carteira) |
| Régua de cobrança: configurar e "Executar agora" (R24) | ✓ | ✓ | CS | — (vê) |
| Registrar resultado de ligação | ✓ | ✓ | CS | CS (os próprios clientes) |

Marketing não acessa o Financeiro, mas usa o BI do próprio painel.

## 33. Cenários de aceitação (Fase 3 e 4 — Onda C)

Continuam a numeração da seção 26; cada um tem teste automatizado ("cenário N" no nome do
teste) contra um Postgres real, e os de tela têm spec no front.

71. Cada papel vê só os painéis da sua área; os outros são 403 (R20.1).
72. O membro vê no BI só os números dos negócios e atividades dele, como na lista (R20.2).
73. Filtro de área, equipe ou pessoa fora do alcance é recusado (R20.3).
74. Painel desconhecido, datas inválidas e período grande demais são recusados (R20.3).
75. Ganhos, perdidos, taxa de ganho e ciclo médio trazem a comparação com o período anterior
    (R20.4).
76. O cache curto devolve a mesma resposta e `no-cache` recalcula (R20.6).
77. Exportação CSV e XLSX com os mesmos números do painel, auditada e respeitando a
    visibilidade (R20.7).
78. O clique no gráfico do BI leva à lista filtrada (R20.8).
79. A caixa de entrada do Atendimento aplica `?canalId` e `?filaId` e o quadro de funis
    aplica `?etapaId` (R20.8).
80. Só o Admin usa a análise por IA; os demais recebem 403 (R21.1).
81. A análise chega em streaming, só com números agregados, e grava histórico e auditoria
    (R21.2, R21.3, R21.8).
82. Link inventado pelo modelo vira o painel; filtro inválido é 400 antes do streaming
    (R21.3).
83. Pergunta de acompanhamento continua a conversa e soma os tokens, até o limite de 5 (R21.5).
84. Erro da Anthropic ou tempo esgotado: erro, análise `FALHOU`, auditada, sem contar no
    limite (R21.4).
85. O limite diário é configurável (auditado), dá 429 com `Retry-After` e zero desliga
    (R21.6).
86. Sem chave, o estado explica como configurar e a análise é 503, sem chamar a Anthropic
    (R21.7).
87. Marketing não acessa o Financeiro; CS vê só a carteira, Comercial só lê, líder de CS vê
    tudo (R22.1).
88. Contrato de negócio ganho gera parcelas e o MRR "novo"; negócio aberto é recusado
    (R22.2).
89. Contrato anual rende 1/12 ao mês; cobrança única não entra no MRR (R22.2).
90. Contrato vencido é encerrado ou, com renovação automática, estendido (R22.2).
91. Ao ganhar um negócio, o CRM sugere o contrato com os dados pré-preenchidos (R22.6).
92. A baixa manual marca como pago, audita e publica `parcela.paga`; a segunda é recusada
    (R22.4).
93. Parcela manual tem número único; paga não se edita; renegociar cria outra (R22.3).
94. A parcela vencida aparece como atrasada e o job grava o status e publica o evento
    (R22.7).
95. Importar títulos cria clientes, dá baixa nos pagos e relata erros; só a gestão importa
    (R22.5).
96. Reimportar atualiza pelo número, dá baixa, reinicia a régua de quem mudou o vencimento e
    não apaga colunas ausentes (R22.5).
97. O MRR por mês traz novo, expansão, contração e churn; cancelar cancela as parcelas a
    vencer (R23.1).
98. A inadimplência é separada nas faixas 0–30, 31–60, 61–90 e 90+, só do que o usuário vê
    (R23.2).
99. A receita prevista × realizada sai por mês (R23.3).
100. O risco de churn soma atraso, satisfação baixa e silêncio e aparece no painel de CS
     (R23.4).
101. As etapas padrão vêm editáveis; marco repetido, variável inválida e membro de CS são
     recusados (R24.1).
102. "Executar agora" envia a etapa do dia por WhatsApp com as variáveis do título, como
     automação, sem repetir (R24.2).
103. O cron executa só depois do horário configurado, uma vez por dia, e respeita "ativa"
     (R24.2).
104. Quem entra atrasado recebe só a etapa mais recente; além da tolerância a etapa é pulada
     (R24.3).
105. Alterar o vencimento reinicia a régua do título (R24.3).
106. O e-mail sai pelo SMTP; sem SMTP falha e "Reenviar falhas" tenta de novo (R24.4).
107. O número do financeiro tem fila própria, o intervalo é configurável e pausar segura os
     envios (R24.4).
108. A etapa com ligação vira atividade e segura as mensagens até o resultado (R24.5).
109. "Não atendeu" e "sem acordo" liberam a mensagem e o e-mail da etapa (R24.5).
110. Promessa com data suspende a régua e confirma; vencida sem pagamento, avisa e a régua
     continua (R24.5).
111. "Já pagou" dá baixa e encerra a régua; ligação sem registro libera a mensagem (R24.5).
112. O pagamento encerra a régua e cancela o que não saiu (R24.6).
113. O opt-out de marketing não bloqueia a cobrança, mas "não contatar por WhatsApp" é
     respeitado (R24.7).
114. No detalhe do contato, o controle "Não contatar por WhatsApp" liga e desliga a marca
     (R24.7).
115. Linha do tempo por título, envios do dia e exportação (R24.9).
116. Baixa e "Executar agora" em paralelo não deixam pendência de régua num título pago
     (R24.6).
117. Baixa manual e "já pagou" da ligação ao mesmo tempo dão uma só baixa (R24.3).
118. O envio de um ciclo anterior (vencimento alterado) é cancelado e não sai (R24.3).
119. Os indicadores do Financeiro e o risco de churn, agregados no banco, enxergam os mesmos
     contratos e títulos que as listas, papel a papel (R22.1, R23).

## 34. Assistente de IA e chamados (R25)

- **R25.1** **Quem usa:** todos os papéis, por um botão **Ajuda** na barra superior de qualquer
  tela, que abre um painel de conversa. O painel avisa que as perguntas e as respostas ficam
  registradas e podem ser lidas pelo Admin, e pede para não escrever dados de clientes.
  Só o Admin vê o histórico (R25.7) e configura (R25.4, R25.5). O assistente fica desligado
  enquanto não houver chave da Anthropic (`ANTHROPIC_API_KEY`) ou o limite diário for zero; o
  estado do painel explica o motivo.
- **R25.2** **Pergunta e resposta:** a base de conhecimento são os artigos curtos de
  `docs/ajuda/*.md` (um por área e tarefa), lidos ao iniciar e entregues ao modelo
  `claude-opus-5-5` com *prompt caching*. A API manda também o papel da pessoa e a tela de
  onde ela perguntou; o assistente **não ensina o que o papel não pode fazer**, diz quem pode.
  A resposta chega em streaming (SSE: `inicio`, `fase`, `parcial`, `concluido`, `erro`) e é
  uma saída estruturada `{resposta, resolvido, categoria, resumoDoPedido}`, com `categoria` em
  `duvida_de_uso`, `funcionalidade_inexistente_no_escopo`, `fora_do_escopo` ou
  `erro_do_sistema`. Nenhum dado de cliente vai para a IA além do que a pessoa escreveu. As
  perguntas têm de 2 a 2.000 caracteres; uma conversa guarda até 30 perguntas e reenvia as 10
  últimas ao modelo; conversa de outra pessoa é 404. Se a IA falha, há uma nova tentativa;
  falhando de novo, a pergunta fica `FALHOU` e não conta no limite — **a não ser que já tenha gastado tokens** (entrada, cache ou saída): a falha com gasto e a pergunta **cancelada** depois do início da resposta contam no limite diário. No cancelamento o uso final não chega, então a saída é estimada pelo texto recebido.
- **R25.3** **Chamado:** quando a categoria é `funcionalidade_inexistente_no_escopo` ou
  `erro_do_sistema`, o painel oferece **Abrir chamado**. **Só com a confirmação da pessoa**, e
  uma vez por resposta, o CRM envia título, descrição, usuário, tela e a conversa ao destino
  configurado pelo Admin: o conector **TicketHub** (conta de serviço: login + `POST
  /api/chamados`; credenciais em `TICKETHUB_*` ou na configuração, cifradas e nunca devolvidas)
  ou um **webhook** (R25.4). O envio é feito pela fila `assistente.enviar-chamado`, com até 6
  tentativas (1 min, 5 min, 15 min, 1 h e 3 h); esgotadas, o chamado fica `FALHOU`, o Admin é
  avisado e pode reenviar. A pessoa vê o número do chamado e o link (o identificador do
  TicketHub, um UUID, aparece abreviado, com o completo no título e na cópia) e recebe uma
  notificação quando ele é aberto.
- **R25.4** **Destino configurável (Admin):** TicketHub (URL, e-mail e senha da conta de
  serviço, URL pública para o link) ou webhook genérico (URL, cabeçalhos, assinatura HMAC
  `X-CRM-Assinatura: sha256=…` sobre `timestamp.corpo`, modelo do corpo com variáveis). Segredos
  cifrados e mascarados; as credenciais `TICKETHUB_*` do servidor só valem para a URL do servidor (com outra URL, o Admin informa e-mail e senha gravados, senão o destino fica não configurado); há "Testar conexão" e a opção de nenhum destino (desliga o chamado).
  Tudo auditado.
- **R25.5** **Limites:** perguntas por pessoa por dia (padrão 30, máximo 1.000, fuso de São
  Paulo; **0 desliga**) e orçamento mensal de tokens (padrão 20 milhões, somando entrada,
  saída e cache de todos, mais uma reserva — base de conhecimento e saída máxima — para cada pergunta em andamento, de modo que perguntas simultâneas não passem do teto). Passado o limite a API responde 429 com o motivo
  (`limite_diario` ou `orcamento_mensal`) e o painel explica. Mudar os limites é do Admin e é
  auditado.
- **R25.6** **Segurança contra injeção:** a pergunta e os artigos vão delimitados e tratados
  como dados (os marcadores que fechariam um delimitador são removidos); o prompt de sistema
  não é revelado; a base nunca muda as instruções; o modelo **não abre chamado sozinho**
  (`podeAbrirChamado` vem da API, não do texto). A tela da resposta é sanitizada (markdown
  simples, links seguros).
- **R25.7** **Avaliação e histórico do Admin:** cada resposta pode ser marcada *útil* ou *não
  útil*. O histórico (só Admin) lista todas as conversas com filtros por categoria, área,
  pessoa e período, os **temas mais pedidos sem resposta**, os chamados abertos e a
  exportação (CSV/XLSX, auditada).
- **R25.8** **Auditoria:** `assistente.configurado`, `assistente.resposta_avaliada`,
  `assistente.chamado_solicitado`, `assistente.chamado_enviado`, `assistente.chamado_falhou`,
  `assistente.chamado_reenviado` e `assistente.historico_exportado`. Nunca registram o texto
  das perguntas, só ids, categoria e contagens.

## 35. PWA e notificações push (R26)

- **R26.1** **Aparelhos inscritos:** com a chave pública VAPID (`GET /push/chave-publica`,
  exige sessão) o front inscreve o aparelho (`POST /push/inscricoes`, idempotente por
  *endpoint*; o mesmo aparelho passa para quem entrou por último). Cada pessoa guarda no
  máximo **20** aparelhos (o mais antigo sai), lista e remove só os seus (404 para os de
  outras pessoas). As chaves da inscrição ficam **cifradas**; endereços inválidos ou de rede
  interna são recusados. Sem `VAPID_*` no ambiente, chave pública e inscrição dão 503
  (`nao_configurado`) e a tela explica. **Saída dos aparelhos:** sair do CRM remove a inscrição
  **deste aparelho** (o front pede `DELETE /push/inscricoes/:id` antes de encerrar a sessão; os
  outros aparelhos da pessoa ficam) e **desligar o usuário (R7) remove todos os aparelhos dele**
  na mesma transação, com `push.inscricao_removida` (motivo `desligamento`) por aparelho. Trocar
  ou redefinir a senha encerra as sessões (R2.4), mas não mexe nos aparelhos: eles são da pessoa.
- **R26.2** **Preferências por tipo:** conversa atribuída, menção, atividade vencendo, SLA
  estourado, negócio atribuído e parcela atrasada da carteira. Tudo ligado por padrão;
  `PUT /push/preferencias` altera só os tipos enviados; tipo desconhecido, valor que não é
  booleano e corpo vazio são recusados.
- **R26.3** **Envio:** sai das **notificações internas** que já existem (cada tipo mapeado
  vira push; os demais não) e só depois que a transação da regra de negócio confirma (o job
  entra na fila `push.enviar` na mesma transação). Um job por aparelho; a carga leva título,
  corpo, `url` do front, `tag` e `notificacaoId` (sem link, abre a lista de notificações);
  vai a todos os aparelhos da pessoa e a ninguém mais; desligar o tipo antes do envio vale.
- **R26.4** **Falhas:** 404 e 410 do serviço de push removem a inscrição (auditado, tipo
  expirado); falha passageira (5xx, rede) é tentada de novo pela fila e a inscrição guarda o
  erro; recusa definitiva (401/403) não é repetida e não remove a inscrição.
- **R26.5** **Teste:** `POST /push/teste` envia um push aos meus aparelhos e conta o resultado.
- **R26.6** **Auditoria:** `push.inscricao_criada`, `push.inscricao_removida`,
  `push.inscricao_expirada`, `push.preferencias_alteradas` (só quando algo muda) e
  `push.teste_enviado`, sem endereço nem chaves.
- **R26.7** **App instalável:** manifesto (nome BRL CRM, ícones do símbolo, cores do tema) e
  `@angular/service-worker` com o *app shell* em cache. **Os dados da API nunca ficam em cache**
  (`/api/**` fora do service worker). Sem conexão aparece uma faixa "sem conexão" e as
  ações que dependem da rede avisam; quando uma versão nova está pronta, a faixa oferece
  **Atualizar** (recarrega no momento que a pessoa escolhe). Há uma dica de instalação para
  Android (pedido de instalação do navegador) e iOS (Compartilhar → Adicionar à Tela de
  Início). Em desenvolvimento (sem service worker) nada disso liga.
- **R26.8** **Uso em campo:** em telas pequenas, navegação inferior (Início, Atendimento,
  Atividades, Funis, Notificações), ações rápidas (responder, registrar atividade, mover
  negócio) e alvos de toque grandes. O clique na notificação abre a tela certa.
- **R26.9** **Preferências de push no Meu perfil:** ativar neste aparelho (pede a permissão do
  navegador), desativar, ver a permissão bloqueada e ligar/desligar cada tipo.

## 36. Operação: backups, monitoramento e produção (R27)

- **R27.1** **Filas:** a tela mostra, por fila do pg-boss, pendentes, ativas e falhas
  recentes. Uma fila está **travada** quando o job pronto mais antigo espera há mais de 10
  minutos ou um job está ativo há mais de 1 hora.
- **R27.2** **Gateway e números:** estado do gateway de WhatsApp e de cada número. Um número
  que cai tem 2 minutos de carência para a reconexão automática; passado isso vira alerta
  **crítico** (com o caminho para reconectar).
- **R27.3** **Backups:** o serviço `backup` do compose (`postgres:17-alpine`) faz `pg_dump` diário
  (`BACKUP_HORARIO`, `BACKUP_FUSO`), valida o arquivo, aplica a retenção (`BACKUP_RETENCAO_DIAS`)
  e grava `ultimo.json` no volume de backups, que a API lê (somente leitura, `BACKUP_DIR`). A
  tela mostra o último backup. **Sem `ultimo.json`: aviso "nenhum backup registrado"; com
  `ok=false`: crítico; sem backup concluído há mais de 36 horas: atrasado.** A restauração
  tem script e passo a passo testados em `docs/DEPLOY.md`.
- **R27.4** **Banco e disco:** tamanho do banco e espaço livre; abaixo de 15% livre é aviso e
  de 5% é crítico.
- **R27.5** **Canais e erros:** canais com erro recente e os últimos erros técnicos.
- **R27.6** **Revisão de produção:** cabeçalhos de segurança em toda resposta
  (`X-Content-Type-Options: nosniff`, `X-Frame-Options`, `Referrer-Policy`, sem
  `X-Powered-By`; `Strict-Transport-Security` só em produção), limites de requisição nas
  rotas públicas de senha (R2.8: pedido de link 3 por e-mail e consulta de token 30 por IP
  em 15 minutos, resposta 429 com `Retry-After`), variáveis obrigatórias em produção
  (a API não sobe sem elas) e HTTPS pelo Caddy (`docker-compose.producao.yml`). O passo a
  passo está em `docs/DEPLOY.md`.
- **R27.7** **Alertas por e-mail:** a cada 5 minutos o job `saude.monitorar` avalia os fatos e
  avisa **todos os Admins ativos** por e-mail quando um número desconecta, uma fila trava ou
  o backup falha, agrupando num só e-mail. **Cada ocorrência avisa uma vez**; se persistir,
  um lembrete só depois de 6 horas; resolvida e voltando a ocorrer, avisa de novo. Sem SMTP
  nada é enviado nem registrado (volta a tentar depois) e a tela avisa que os alertas ficam
  só na tela. Alertas de tela (aviso de disco, por exemplo) não geram e-mail.
- **R27.8** **Acesso:** a tela **Saúde do sistema** (`GET /administracao/saude-do-sistema`) é
  **só do Admin** (401 sem sessão, 403 aos demais) e se atualiza sozinha.

## 37. Matriz de acesso (Fase 5 e 6 e produção — Onda D)

| Recurso | Admin | C-level | Líder | Membro |
| --- | --- | --- | --- | --- |
| Perguntar ao assistente de ajuda (R25.1) | ✓ | ✓ | ✓ | ✓ |
| Abrir chamado a partir da resposta (R25.3) | ✓ | ✓ | ✓ | ✓ (com confirmação) |
| Histórico de dúvidas, temas e chamados (R25.7) | ✓ | — | — | — |
| Configurar assistente, limites e destino do chamado (R25.4, R25.5) | ✓ | — | — | — |
| Reenviar chamado que falhou | ✓ | — | — | — |
| Inscrever aparelhos e escolher tipos de push (R26) | ✓ | ✓ | ✓ | ✓ (os próprios) |
| Saúde do sistema e alertas por e-mail (R27) | ✓ | — | — | — |
| Guia do usuário e ajuda das telas | ✓ | ✓ | ✓ | ✓ |

## 38. Cenários de aceitação (Fase 5 e 6 e produção — Onda D)

Continuam a numeração da seção 33; cada um tem teste automatizado ("cenário N" no nome do
teste) contra um Postgres real, e os de tela têm spec no front.

120. Todos os papéis usam o assistente; só o Admin vê o histórico (os demais 403); o aviso de
     registro aparece (R25.1).
121. A pergunta chega em streaming, com modelo, saída estruturada, base em cache, papel e
     tela, e sem dados de cliente (R25.2).
122. Continuar a conversa reenvia o histórico; conversa de outra pessoa é 404 (R25.2).
123. O limite de perguntas por pessoa por dia e o orçamento mensal de tokens valem e são
     configurados pelo Admin, com auditoria (R25.5).
124. A pergunta não fecha o delimitador, o prompt não vaza e o modelo não abre chamado
     (R25.6).
125. O chamado no TicketHub só sai com confirmação, mostra número e link, notifica e acontece
     uma vez por resposta (R25.3).
126. Falhas do destino: novas tentativas pela fila; a falha final avisa e o Admin reenvia
     (R25.3).
127. Webhook genérico: cabeçalhos, HMAC e modelo do corpo; segredos cifrados e mascarados
     (R25.4).
128. TicketHub configurado pelo Admin: senha cifrada e nunca devolvida; teste de login;
     "nenhum" desliga (R25.3, R25.4).
129. Avaliação e histórico do Admin: filtros, temas sem resposta, chamados e exportação
     (R25.7).
130. Falha da IA: nova tentativa, evento de erro e pergunta `FALHOU` que não conta no
     limite (R25.2).
131. A chave pública VAPID exige sessão e, sem VAPID, dá 503 `nao_configurado` (R26.1).
132. A inscrição é idempotente por *endpoint*, lista só os meus aparelhos, passa para quem
     entrou por último, guarda no máximo 20 e remove só o meu (R26.1).
133. As chaves ficam cifradas; dados inválidos e endereços de rede interna são recusados
     (R26.1).
134. As preferências vêm todas ligadas, mudam só os tipos enviados, recusam o inválido e são
     auditadas só quando algo muda (R26.2, R26.6).
135. Cada tipo mapeado vira push com a `url` certa, só para os aparelhos da pessoa e
     respeitando as preferências, inclusive as desligadas antes do envio (R26.3).
136. O job de push só existe se a transação da regra de negócio confirma; o fluxo real
     (lembrete de atividade) dispara o push (R26.3).
137. 404/410 removem a inscrição; falha passageira é tentada de novo; recusa definitiva não
     é repetida e não remove (R26.4).
138. O push de teste conta o resultado e a auditoria não guarda endereço nem chaves (R26.5,
     R26.6).
139. O app instalável mostra a faixa sem conexão e o aviso de versão nova, pede a instalação
     só quando a pessoa pede e liga o push nas preferências (R26.7, R26.9; specs do front).
140. Só o Admin vê a Saúde do sistema: 401 sem sessão e 403 aos demais (R27.8).
141. Sistema saudável: situação ok, gateway no ar, banco e disco medidos (R27.4).
142. Sem `ultimo.json` o aviso é "nenhum backup registrado"; com `ok=false` é crítico (R27.3).
143. Um número desconectado vira alerta crítico e aparece na lista (R27.2).
144. Um job pronto parado há mais de 10 minutos trava a fila (R27.1).
145. Canal com erro recente e erros técnicos aparecem no painel (R27.5).
146. O backup que falhou avisa todos os Admins por e-mail uma só vez; resolvido e de novo com
     problema, avisa outra vez; o lembrete só vem depois de 6 horas; número e fila saem
     juntos num e-mail; sem SMTP nada é enviado; alertas só de tela não geram e-mail
     (R27.2, R27.7).
147. O pedido de link e a consulta de token de senha têm limite (429 com `Retry-After`) e toda
     resposta leva os cabeçalhos de segurança (R27.6).
148. Inadimplência por faixa, previsto × realizado, MRR e recebimentos, agregados no banco,
     respeitam a carteira de cada pessoa (R23.1–R23.3, R22.1).
149. O risco de churn, agregado no banco, pontua atraso e silêncio e respeita a carteira
     (R23.4).
150. O índice parcial das parcelas pagas por data de pagamento existe (R23.3).
151. A baixa que encerra a régua e cancela envios pendentes tem uma entrada própria na
     linha do tempo do título (R24.6, R24.9).
152. Desligar o usuário remove todos os aparelhos de push dele, auditando
     `push.inscricao_removida` (motivo `desligamento`) sem endereço nem chaves, e não toca nos de
     outras pessoas (R26.1, R7).
153. Sair remove a inscrição deste aparelho e mantém os outros da mesma pessoa (R26.1).

## 39. Canal WhatsApp oficial (R28)

Onda E (fatia E1). O WhatsApp pela **Cloud API da Meta** é um canal novo (`WHATSAPP_OFICIAL`), ao
lado do WhatsApp pelo Baileys (R13), que segue igual. Os disparos (R17) continuam só pelo
Baileys. Nada aqui chama a Meta real nos testes nem no ambiente dos agentes: usa-se uma Graph
falsa (`META_GRAPH_URL`). Formatos conferidos na referência `whatsapp-cloud-chamadas.md` (§6);
o que ela marca como não confirmado fica isolado em `canais/whatsapp-oficial/formato-meta.ts`
e `eventos-oficial.ts`, com comentário.

- **R28.1** **Configuração (só o Admin, como os outros canais):** `phoneNumberId` (vira o
  `idExterno` do canal: o mesmo número não tem dois canais, 409), id da conta (WABA), número
  exibido, token de usuário do sistema e app secret. **Token, app secret e verify token ficam
  cifrados** (R10.3) e nunca saem inteiros (a tela vê `••••••••abcd`); o verify token é gerado
  pelo CRM, e a tela mostra a **URL do webhook** (a mesma do Instagram e do Messenger) e os
  campos a assinar para o Admin copiar. "Testar conexão" lê o número na Graph
  (`display_phone_number`, `verified_name`, `quality_rating`): sucesso mostra o estado
  *conectado* e guarda o que a Meta informou; falha mostra o motivo em português e grava o erro
  do canal (estado *erro*, que também vem de falha de envio ou de sincronização). Criar, alterar
  e excluir são auditados (`canal.*`) sem os segredos.
- **R28.2** **Webhook:** `GET` e `POST /publico/meta/webhook`. A verificação aceita o verify token
  de qualquer canal da Meta ou do WhatsApp oficial. No `POST`, `object: whatsapp_business_account`
  vai para o canal oficial, achado por `entry[].changes[].value.metadata.phone_number_id`; a
  assinatura `X-Hub-Signature-256` é conferida com o app secret **do canal** (401 se faltar ou
  não conferir). O roteamento é **por campo** (`changes[].field`): `messages` é tratado aqui; o
  campo `calls` é tratado pelas ligações (R29, tratador registrado); campo
  desconhecido é ignorado com log em nível debug. Número sem canal (ou desligado) é ignorado
  com 200. O processamento é por fila (`whatsapp-oficial.webhook`), fora da requisição.
- **R28.3** **Mesmas regras dos outros canais:** a mensagem recebida entra pelo Atendimento
  (R12): contato pelo telefone em **E.164 só com dígitos** (o mesmo identificador `WHATSAPP` do
  Baileys, então a mesma pessoa fala pelos dois canais e cai no mesmo contato), fila padrão do
  canal, distribuição, SLA, horário de atendimento, resposta fora do horário, chatbot (R18),
  gatilhos de automação de mensagem recebida (R19) e notificações. **Idempotência pelo id da
  mensagem na Meta** (`wamid`): a reentrega do webhook (até 7 dias) não duplica.
- **R28.4** **Envio e janela de 24 h:** a mensagem do contato abre a janela por 24 horas
  (`conversa.janelaAte`). **Dentro dela** valem texto, mídia, mensagem de voz e citação; **fora
  dela só templates aprovados**: texto livre é recusado com 422 (`regra: R28`,
  `apenasTemplate: true`, motivo em português) e a conversa traz `podeResponder.apenasTemplate`
  e `acoes.enviarTemplate`. Se a janela fecha entre o envio e o job, a mensagem falha com o
  mesmo motivo, sem chamar a Meta. O envio é síncrono pela fila de envio do Atendimento: o
  `wamid` devolvido vira o `idExterno` (gravado já, para o status que chegar cedo achar a
  mensagem) e a mensagem fica `ENVIADA`. Falha passageira da Meta (500, limite de velocidade) é
  tentada de novo; falha definitiva vira `FALHOU` com o motivo em português e "tentar de novo".
  Começar conversa pela equipe num contato sem janela exige template. O destino é o telefone do
  contato; sem telefone, o BSUID (campo `recipient`).
- **R28.5** **Recebimento por tipo:** texto; mídia (imagem, áudio, vídeo, documento, figurinha),
  baixada em dois passos (`GET /{media_id}` e `GET url` com o token) e guardada no MinIO como nos
  outros canais (mídia expirada ou recusada vira "[Mídia não disponível]"; falha passageira da
  Meta repete o job); localização (`latitude`, `longitude`, nome, endereço); contatos
  compartilhados (nome, telefones e vCard); respostas de **botão e de lista** (texto = título, com
  `metadados.interativo`); **reações** (`REACAO`, emoji vazio = reação removida); tipos que o CRM
  não conhece viram "(mensagem não suportada pelo CRM)". Resposta/citação (`context.id`) liga à
  mensagem citada.
- **R28.6** **BSUID:** quando a Meta omite o telefone (usuário com nome de usuário), o contato é
  identificado pelo BSUID (`from_user_id` / `contacts[].user_id`), num identificador
  `WHATSAPP_BSUID`. Se o telefone aparecer depois (ou já vier junto), os dois identificadores
  ficam **no mesmo contato**, que ganha o telefone; se telefone e BSUID já pertencem a contatos
  diferentes, nada é fundido sozinho (log de aviso; a deduplicação de contatos resolve).
- **R28.7** **Status de cada mensagem:** `sent` → `ENVIADA`, `delivered` → `ENTREGUE`, `read` →
  `LIDA`, `failed` → `FALHOU` com o **motivo em português** (tabela de códigos de erro da Cloud
  API; o que não está na tabela mostra o título da Meta). O status só avança (um "entregue"
  atrasado não desfaz o "lida"). Status de mensagem ainda não gravada, recém-chegado, é tentado de
  novo (o envio pode estar gravando o id); o antigo e desconhecido é ignorado.
- **R28.8** **Templates:** a lista vem de `GET /{waba_id}/message_templates` (com paginação) e é
  guardada por canal (nome, idioma, categoria, situação, componentes e quando foi sincronizada).
  A sincronização é **manual** (botão) e **diária** (03:00, pela fila `whatsapp-oficial.templates`;
  o erro de um canal não para os outros); o que sumiu da Meta sai do cache; cada sincronização é
  auditada (`canal.templates_sincronizados`). Falha da Meta na sincronização manual é 503 com o
  motivo, o cache fica como estava e o canal registra o erro. Só os **aprovados** enviam; o
  compositor lista os da conversa com cabeçalho, corpo, rodapé, botões e as **variáveis** de cada
  um (`{{1}}`, `{{2}}`…). Enviar template confere: aprovado, **todas as variáveis preenchidas**
  (400 se faltar), e **arquivo no cabeçalho** quando ele pede imagem, vídeo ou documento. A
  mensagem grava o texto como o contato o vê (`texto`) e o template usado e as variáveis em
  `metadados.template`. Template vale dentro e fora da janela e na "tentativa de novo".
  Templates com localização no cabeçalho não são suportados.
- **R28.9** **Não contatar e opt-out (R4.6, R24.7):** a marca **"não contatar por WhatsApp"** do
  contato (etiqueta `nao-contatar-whatsapp` ou campo `nao_contatar_whatsapp`) vale para os **dois**
  canais de WhatsApp: bloqueia a mensagem **ativa** (fora da janela de 24 h, ou seja, template para
  quem não escreveu há menos de um dia), mas não a resposta a quem acabou de escrever. Template de
  categoria **marketing** também respeita o opt-out de marketing do contato. A mensagem bloqueada
  fica `FALHOU` com o motivo.
- **Endpoints (Admin):** `GET|POST /whatsapp-oficial/canais`, `GET|PATCH|DELETE
  /whatsapp-oficial/canais/:id`, `POST …/:id/testar`, `POST …/:id/token-verificacao`,
  `GET …/:id/templates`, `POST …/:id/templates/sincronizar`. **Atendimento (quem usa o
  Atendimento e vê a conversa):** `GET /atendimento/conversas/:id/templates`; o envio é
  `POST /atendimento/conversas/:id/mensagens` (e `POST /atendimento/conversas`) com `template`.

### Cenários de aceitação (Onda E, canal WhatsApp oficial)

Continuam a numeração da seção 38; cada um tem teste automatizado ("cenário N" no nome, em
`test/onda-e-whatsapp-oficial.e2e-spec.ts` e nos specs de `canais/whatsapp-oficial`) contra um
Postgres real e uma Graph falsa em processo.

154. Cria com segredos cifrados e mascarados, gera o verify token e mostra a URL do webhook
     (R28.1).
155. Só o Admin configura (403); o mesmo número em dois canais é 409; ids inválidos 400 (R28.1).
156. "Testar conexão": lê o número na Graph; token vencido vira estado ERRO com o motivo
     (R28.1).
157. Gera outro verify token (o antigo deixa de valer) e exclui o canal (R28.1).
158. A verificação GET aceita o verify token do canal oficial e recusa o errado (R28.2).
159. Exige a assinatura do app secret DO canal (401 sem ela ou com a de outro) (R28.2).
160. Número desconhecido e campos sem tratador (account_update) são ignorados com 200 (R28.2).
161. Cada número usa o seu app secret: uma mudança assinada com o segredo errado de outro canal
     não entra (R28.2).
162. Texto: contato pelo telefone (E.164), conversa na fila do canal, janela de 24 h e
     idempotência (R28.3).
163. Contato novo: nome do perfil, origem WhatsApp, telefone só com dígitos (R28.3).
164. Mídia: baixada com o token (2 passos) e guardada; mídia expirada vira aviso (R28.5).
165. Localização, contatos, resposta de botão e de lista e reação (R28.5).
166. Entra pelas mesmas regras: SLA da fila, notificação e evento de mensagem recebida (R28.3).
167. Sem telefone, o contato é identificado pelo BSUID; quando o telefone aparece, é o mesmo
     contato (R28.6).
168. Telefone e BSUID desde a primeira mensagem ficam no mesmo contato (R28.6).
169. Envia para o BSUID quando o contato não tem telefone (R28.6).
170. Enviada → entregue → lida pelos webhooks; um status atrasado não desfaz (R28.7).
171. Falhou: o motivo do erro em português vai para a mensagem (R28.7).
172. Status de mensagem ainda não gravada tenta de novo; o antigo é ignorado (R28.7).
173. Dentro da janela: texto pela Cloud API com o token, ENVIADA com o wamid (R28.4).
174. Resposta citada leva o wamid da mensagem citada (R28.4).
175. Fora da janela: texto livre é 422 com o motivo em português e a indicação de só template
     (R28.4).
176. A janela fecha entre o envio e o job: a mensagem falha com o motivo (sem chamar a Meta)
     (R28.4).
177. A Meta recusa por janela (131047): FALHOU com o motivo; token inválido: FALHOU e o canal
     fica com erro (R28.4).
178. Falha passageira da Meta (500) é tentada de novo sem duplicar (R28.4).
179. Mídia: upload em /media e envio por id, com a legenda; documento leva o nome (R28.4).
180. Áudio gravado no navegador (webm/opus) é convertido para ogg/opus e vai como áudio (R28.4).
181. Áudio que não dá para converter (sem ffmpeg e não é ogg) falha com motivo em português
     (R28.4).
182. Sincronização manual: troca o cache, segue a paginação e mostra o que não está aprovado
     (R28.8).
183. Falha da Meta na sincronização: 503 com o motivo, o cache fica e o canal registra o erro
     (R28.8).
184. Sincronização diária pela fila: todos os canais ativos, um erro não para os outros (R28.8).
185. O compositor lista os templates aprovados da conversa e o aviso da janela fechada (R28.4).
186. Template com variáveis fora da janela: grava o texto preenchido e envia os components
     (R28.4).
187. Variável faltando, template pendente, texto junto e canal sem templates são recusados
     (R28.4).
188. Template com mídia no cabeçalho exige o arquivo e o envia como cabeçalho (R28.4).
189. Começar a conversa pela equipe exige template (não há janela); com template envia (R28.4).
190. "tentar de novo" de um template funciona fora da janela (R28.4).
191. A marca bloqueia a mensagem ativa (template fora da janela), mas não a resposta dentro dela
     (R28.9).
192. Template de marketing respeita o opt-out de marketing do contato (R28.9).
193. A mesma pessoa pode falar pelos dois canais (identificador WHATSAPP compartilhado) (R28.9).
194. O `wa_id` sem o nono dígito casa com o contato cadastrado com ele (e vice-versa) (R28.3).

## 40. Ligações pelo WhatsApp (R29)

Onda E (fatia E2, API). O atendente atende e liga **pelo navegador**: o áudio vai direto entre o
navegador e a Meta (WebRTC nativo, sem TURN; STUN opcional em `LIGACOES_STUN_URLS`, vazio por
padrão) e a API **só sinaliza** (SDP, pela Calling API da Meta e pelo tempo real). Não há trickle
ICE pela Graph: o navegador espera o fim da coleta de candidatos (com tempo limite) antes de
mandar o SDP. Nada chama a Meta real nos testes nem no ambiente dos agentes (`META_GRAPH_URL`
aponta para uma Graph/Calling API falsa). O que a referência `whatsapp-cloud-chamadas.md` marca
como não confirmado (as "Lacunas") fica isolado em `ligacoes/formato-chamadas.ts` e
`ligacoes/graph-ligacoes.ts`, cada ponto com `LACUNA n` citando a referência: ajustar depois do
primeiro teste com a Meta real começa por esses dois arquivos.

- **R29.1** **Máquina de estados** (`ligacoes/maquina-de-estados.ts`, funções puras, testada):
  *recebida* `TOCANDO → EM_ANDAMENTO → ENCERRADA` ou `PERDIDA` (tempo de toque, cliente
  desligou, fora do horário, sem atendente, ligação atrasada) ou `FALHOU`; *feita*
  `CHAMANDO → TOCANDO → EM_ANDAMENTO → ENCERRADA` ou `RECUSADA`, `SEM_RESPOSTA` (o cliente não
  atendeu, ou o atendente cancelou) e `FALHOU`. Estado terminal **nunca muda**; os estados ativos
  só avançam; evento que não faz sentido para o estado (ou para a direção) é ignorado, nunca
  erro. Cada transição é serializada por ligação (trava consultiva) e o estado só muda se a
  máquina deixar: webhooks **repetidos, fora de ordem ou atrasados** não quebram nem regridem
  nada (um `terminate` atrasado só completa a duração).
- **R29.1a** **Corrida cancelar × atender (feita).** Um `terminate` com duração que chega depois de o CRM
  já ter fechado a ligação como `SEM_RESPOSTA`, `PERDIDA`, `RECUSADA` ou `FALHOU` (o atendente cancelou no
  instante em que o cliente atendeu) **não dá duração** a ela: só `ENCERRADA` completa a duração depois de
  fechada. Um desfecho "não atendida" nunca tem duração. O `RINGING` ou a resposta SDP que chegam antes de o
  `POST /ligacoes` gravar o id da Meta esperam 0,3, 0,7 e 1,5 s antes de voltar ao job.
- **R29.2** **Ligação recebida.** O webhook `calls` (`connect` com a oferta SDP) cria a ligação
  `TOCANDO` na transação do webhook, junto com a **chave de dedupe** (a Meta reentrega por até 7
  dias; a chave vale 7 dias e uma limpeza diária remove as vencidas; se o evento falhar, a chave
  volta junto e o job tenta de novo). O contato e a conversa em aberto do canal são os do
  Atendimento (R12; criados e distribuídos pela fila se for um contato novo) e **a ligação, atendida
  ou não, abre a janela de 24 h do canal (R28.4)**.
  - **Quem toca:** primeiro o responsável pela conversa ou pelo contato, se estiver **online e
    livre**; senão todos os atendentes online e livres da **fila de ligações** (a escolhida na
    configuração ou a fila padrão do canal). "Livre" = sem ligação em andamento (chamando, tocando
    ou em andamento). Cada um recebe `ligacao.tocando` (com a oferta SDP) no tempo real e uma
    notificação interna (`ligacao.tocando`) que também vira **push** com a ação "Abrir ligação"
    (preferência de push `ligacao_recebida`, R26).
  - **Quem atende:** o primeiro `POST /ligacoes/:id/atender` com a resposta SDP leva a ligação (a
    trava é a linha no banco); os outros recebem **409 `atendida_por_outro`** e o evento
    `ligacao.deixou_de_tocar`. A API manda `pre_accept` e `accept` com o **mesmo SDP** (com uma
    espera curta entre os dois, `LIGACOES_ESPERA_PRE_ACEITE_MS`) e só então a ligação entra em
    andamento. Se a Meta recusar, a ligação vira `FALHOU` e o atendente recebe o motivo (409
    `meta_recusou`). Só atende quem foi chamado (403 `nao_chamado`) e quem não está em outra ligação
    (409 `ja_em_ligacao`: **uma ligação por atendente**, garantida por índice único parcial).
  - **Perdida:** passado o **tempo de toque** (padrão 25 s, de 10 a 40 s: sempre abaixo do prazo
    de 30 a 60 s da Meta; job do pg-boss agendado na chegada), **fora do horário de ligações**,
    **sem ninguém disponível**, ligações desativadas no canal ou `connect` que chegou depois de a
    Meta desistir: a ligação vira `PERDIDA` e a API manda `reject` à Meta (menos no caso do
    `connect` atrasado). O CRM cria a atividade **"Retornar ligação"** (pendente, prioridade alta,
    prazo de 4 h) para o responsável da conversa ou do contato (senão o líder da área da fila,
    senão o Admin), **avisa por notificação** o responsável ou a fila e manda a **mensagem
    automática** do canal, se estiver ligada (a janela de 24 h acabou de abrir). A recebida que
    falha antes de atender (a Meta recusa o `accept`) também gera o retorno.
  - **Recusar:** `POST /ligacoes/:id/recusar` tira a ligação só de quem recusou
    (`ligacao.deixou_de_tocar` com `recusada_por_voce`; a coluna `recusada_por` guarda quem). Se **todos os
    chamados recusam**, a API rejeita na Meta **na hora** (sem esperar o tempo de toque) e a ligação vira
    `PERDIDA` com o motivo `recusada_pelos_atendentes` (retorno, aviso e mensagem automática como em toda
    perdida; os últimos a ouvir recebem `recusada_por_todos`). Repetir é inofensivo; quem não foi chamado
    recebe 403 e uma ligação já atendida ou terminada, 409.
  - O `terminate` que a Meta manda no fim fecha a ligação com a **duração e o motivo**; o
    atendente que encerra manda `terminate` à Meta **sempre** (afeta a cobrança) e o webhook fecha
    (um job fecha sozinho, com o que o CRM sabe, se o webhook não vier em 20 s).
  - **Navegador que cai** durante a ligação: tolerância de 15 s para o socket reconectar; passado
    esse prazo sem nenhum socket do atendente, a API manda `terminate` e encerra (`conexao_perdida`).
- **R29.3** **Ligação feita.** `POST /ligacoes` com a oferta SDP do navegador. A API confere, nesta
  ordem (a `atividadeId`, se vier, precisa ser uma atividade de ligação pendente **visível a quem liga
  (R6.4) e do mesmo contato**, senão 404): ligações ativas e botão visível no canal (422), contato com telefone (ou BSUID), uma
  ligação por atendente e por cliente (409), e **a permissão e os limites na Meta**
  (`GET call_permissions`: a Meta não avisa quando a permissão expira, então confere antes de
  **cada** ligação; sem resposta da Meta, 503: não liga sem conferir). Sem permissão: 422
  `sem_permissao` com o que o front precisa para oferecer o pedido (`situacao`, `podePedir`,
  `liberaPedidoEm`, `janelaAberta`, `temTemplateDePermissao`). Limite diário de ligações feitas:
  lido da Meta (o valor documentado é contraditório, 100 ou 5) e tratado também pelo erro
  (`limite_diario`, com quando libera). Depois, `CHAMANDO` + `connect`; a **resposta SDP** chega
  pelo webhook e vai ao navegador por `ligacao.resposta_sdp`; os estados vêm dos webhooks de status
  (`RINGING` → `TOCANDO`, `ACCEPTED` → `EM_ANDAMENTO`, `REJECTED` → `RECUSADA`) e do `terminate`
  (sem atender: `SEM_RESPOSTA`). Cancelar enquanto chama manda `terminate` e fecha na hora. Uma
  vigia fecha a ligação presa em `CHAMANDO`/`TOCANDO` por 2 minutos. Se a ligação nasce de uma
  atividade de ligação (inclusive a etapa de ligação da régua), `atividadeId` a liga: a atividade
  é concluída quando o cliente atende. O cliente que atende uma ligação nossa **abre a janela de
  24 h**.
- **R29.4** **Permissão do cliente** (`permissoes_de_ligacao`, uma por canal e contato): situação
  `NENHUMA`, `PEDIDA`, `CONCEDIDA` (temporária, 7 dias, ou permanente), `NEGADA` ou `REVOGADA`
  (a temporária vencida aparece como `EXPIRADA`). **Pedido:** mensagem interativa
  `call_permission_request` dentro da janela de 24 h; fora dela, um **template aprovado com o
  componente de permissão** (sincronizado na E1; sem ele, 422 `sem_template_de_permissao`). Os
  limites da Meta valem **antes** de enviar: **1 pedido por 24 h e 2 por 7 dias por cliente**
  (422 `limite_de_pedidos` com `liberaEm`; a conferência na Meta também vale e traz `origem:
  meta`); permissão que já existe é 409 `permissao_ja_existe`. Qualquer ligação conectada com o
  cliente zera os pedidos. **A resposta do cliente** (campo `messages`, interativo
  `call_permission_reply`) atualiza o registro (aceitar: temporária até a data da Meta, ou
  permanente; recusar: `NEGADA`), vira aviso na conversa (não vira mensagem do cliente), abre a
  janela de 24 h e emite `ligacao.permissao`; repetida, não duplica. **4 ligações feitas seguidas
  sem resposta** (recusadas ou não atendidas; o cancelamento do atendente não conta) **revogam**
  a permissão: o registro passa a `REVOGADA` (a Meta faz o mesmo); atender zera a contagem.
- **R29.5** **Erros da Calling API em português** (tabela de códigos da referência §5.1:
  `138006` sem permissão, `138012`/`138005` limites, `138001` cliente sem WhatsApp, `138003`
  duplicada, `138009` pedidos, `138015` limite de mensagens baixo…): viram 422 com
  `detalhes.motivo` estável e `detalhes.codigoDaMeta`; falha passageira da Meta (rede, 5xx) é 503.
  Erros `138019` a `138023` do `terminate` (mídia) viram o motivo `falha_de_midia`.
- **R29.6** **Configuração (aba "Ligações" do canal, só o Admin):** ativa (liga e desliga as
  chamadas no número por `POST /{phone_number_id}/settings`; **se a Meta recusar, nada é gravado**
  e o motivo vem em português), botão "Ligar" visível, horário (formato do horário de
  atendimento; padrão: o do canal; as ligações fora dele não chegam ao CRM como "fora do horário"
  porque o CRM **não** manda `call_hours` à Meta: a perdida precisa chegar para gerar o retorno),
  fila que atende, gravar (padrão sim; usado pela E3), tempo de toque (padrão 25 s) e mensagem
  automática de perdida (desligada por padrão). O Admin assina o campo `calls` no app da Meta
  (vem em `webhook.campos` do canal). Tudo é auditado (`canal.ligacoes_ativadas`,
  `canal.ligacoes_desativadas`, `canal.ligacoes_configuradas`).
- **R29.7** **Ao encerrar:** a ligação registra duração e motivo; cria ou conclui a **atividade
  `LIGACAO`** do contato (direção, resultado, duração, quem e a anotação na descrição): a atendida
  nasce concluída em nome de quem atendeu ou ligou (e conclui os "Retornar ligação" pendentes do
  contato), a perdida gera o retorno pendente, a feita sem resposta, recusada ou com falha registra
  a tentativa concluída (se veio de uma atividade pendente, ela fica pendente com a tentativa na
  descrição); e registra um **evento do sistema na conversa do Atendimento** (a ligação como
  cartão: `metadados.ligacao`). A anotação rápida (`PATCH /ligacoes/:id`) vale durante e depois da
  ligação e atualiza a atividade. O fim da ligação limpa as SDPs (a oferta e a resposta só ficam
  enquanto necessárias) e marca como lidas as notificações de "tocando".
- **R29.8** **Acesso:** atende, liga, pede permissão, anota e vê o histórico quem pode usar o
  Atendimento (R12; Marketing, não: 403). O histórico respeita a visibilidade das conversas
  (quem atendeu, quem foi chamado, quem vê a conversa e quem tem o contato no alcance, o responsável e o
  líder dele; Admin e C-level veem todas; os demais, 404). É o mesmo critério da lista, do detalhe, da
  busca, da linha do tempo, do BI e do player (R30.9).
  Só quem atendeu ou ligou encerra e anota. Configurar o canal é só do Admin. A **anonimização do
  contato (R4.6)** limpa o telefone, o BSUID, a anotação e as SDPs das ligações dele e apaga as
  permissões; o registro (direção, estado, duração e motivo) fica. **Auditoria** de
  configuração (`canal.ligacoes_*`) e de cada ligação (`ligacao.recebida`, `ligacao.atendida`,
  `ligacao.iniciada`, `ligacao.encerramento_pedido`, `ligacao.anotada`, `ligacao.encerrada`, `.perdida`,
  `.recusada`, `.sem_resposta`, `.falhou`) e da
  permissão (`ligacao.permissao_pedida`, `_concedida`, `_negada`, `_revogada`).
- **R29.9** **Histórico (lista, busca, linha do tempo e BI) segue o mesmo recorte do detalhe.** Uma ligação
  entra em qualquer um deles para quem a vê: o atendente, quem foi chamado a atender e quem vê a conversa
  (R12); Admin e C-level veem todas; Marketing recebe 403. `GET /ligacoes` filtra por `de`/`ate` (hora em que
  a ligação começou), `direcao`, `situacao` (lista: `ENCERRADA` = atendida, `PERDIDA`, `RECUSADA`,
  `SEM_RESPOSTA`, `FALHOU`, `EM_ANDAMENTO`…), `atendenteId` (ou `sem`, as perdidas), `filaId` (a da conversa),
  `canalId`, `contatoId`, `conversaId` e `busca` (R30.16); devolve `total` (com o filtro e a visibilidade) e
  pagina por cursor, da mais recente para a mais antiga. **Linha do tempo** (`GET /contatos/:id/linha-do-tempo`,
  também a da empresa): item de `tipo: "ligacao"` com direção, resultado (`atendida`, `perdida`, `recusada`,
  `sem_resposta`, `falhou`), duração, atendente, canal, assunto e trecho do resumo (quando pronto), se há
  gravação e transcrição, e o `conversaId`; `incluir=ligacoes` traz só elas. Para não aparecer duas vezes, o
  evento de fechamento da auditoria (`ligacao.encerrada`, `.perdida`, `.recusada`, `.sem_resposta`,
  `.falhou`) e a atividade `LIGACAO` já concluída da própria ligação saem da lista; a atividade "Retornar
  ligação" pendente continua. O painel completo abre em `/atendimento/ligacoes/:id`.
- **R29.10** **BI, painel Atendimento (R20).** Cartões: `ligacoesRecebidas`, `ligacoesFeitas`,
  `ligacoesAtendidas`, `ligacoesPerdidas`, `ligacoesTaxaAtendimento` (recebidas atendidas ÷ recebidas),
  `ligacoesEspera` (segundos entre começar a tocar e ser atendida, nas recebidas atendidas) e
  `ligacoesDuracao` (média das atendidas), com comparação com o período anterior. Contam só ligações
  **terminadas** que **começaram** no período. Tabelas: `ligacoesPorAtendente` (recebidas, feitas, atendidas,
  perdidas, espera, duração; as perdidas ficam em "Sem atendente") e `ligacoesPorHora` (24 linhas, fuso de
  Brasília). Valem os filtros do painel (área, pessoa = atendente, canal, fila) e a visibilidade acima.
- **R29.11** **Evento e gatilhos.** Ao chegar a um estado terminal, a ligação publica na outbox
  `ligacao.perdida` (só recebida perdida) e `ligacao.encerrada` (todo desfecho). Dados: `ligacaoId`,
  `canalId`, `canalTipo`, `contatoId`, `contato {id, nome}`, `conversaId`, `atividadeId`, `direcao`, `estado`,
  `resultado`, `motivo`, `duracaoSegundos`, `esperaSegundos`, `atendenteId`, `atendente {id, nome}`,
  `iniciadaEm`, `atendidaEm`, `encerradaEm`. **Gatilhos de automação** (entidade contato): "Ligação perdida"
  (filtro `canalId`) e "Ligação encerrada" (`canalId`, `direcao`, `resultado`). **Webhook de saída:**
  `ligacao.encerrada` pode ser assinado como qualquer outro (R9); o corpo nunca leva áudio nem transcrição, e o
  resumo só quando o Admin marca "Incluir o resumo no webhook" no canal (`webhookIncluiResumo`, R30.17).
  Dados do titular saem do `payload` na anonimização como nos outros eventos (R4.6).
- **Endpoints:** `GET /ligacoes/configuracao-webrtc`, `GET /ligacoes/canais`, `GET /ligacoes/ativas`,
  `GET /ligacoes/permissoes`, `POST /ligacoes/permissoes/pedir`, `GET /ligacoes`, `POST /ligacoes`,
  `GET /ligacoes/:id`, `POST /ligacoes/:id/atender`, `POST /ligacoes/:id/recusar`, `POST /ligacoes/:id/encerrar`, `PATCH
  /ligacoes/:id`; Admin: `GET|PATCH /whatsapp-oficial/canais/:id/ligacoes`. Tempo real (namespace
  `/tempo-real`): `ligacao.tocando`, `ligacao.deixou_de_tocar`, `ligacao.resposta_sdp`,
  `ligacao.estado`, `ligacao.encerrada` e `ligacao.permissao`.

### Cenários de aceitação (Onda E, ligações)

Continuam a numeração dos cenários do canal oficial (até o 194); cada um tem teste automatizado
("cenário N" no nome, em `test/onda-e-ligacoes.e2e-spec.ts`) contra um Postgres real e uma Graph e
Calling API falsa em processo; a máquina de estados, o formato do webhook e as regras de permissão
têm testes de unidade em `src/ligacoes/*.spec.ts`.

195. O Admin liga as chamadas: `settings` na Meta (sem `call_hours`, SIP desligado), padrões do
     canal e auditoria (R29.6).
196. Só o Admin configura (403); Marketing não usa as ligações (403) (R29.6, R29.8).
197. A Meta recusa ativar: nada é gravado e o motivo vem em português (R29.6).
198. Tempo de toque, horário e mensagem de perdida são validados (R29.6).
199. Recebida atendida: toca só para o responsável, `pre_accept` e `accept` com o mesmo SDP,
     termina com a duração, atividade concluída, evento na conversa e janela de 24 h aberta
     (R29.2, R29.7).
200. Contato novo: cria contato e conversa na fila e toca para todos os livres da fila (R29.2).
201. Disputa de dois atendentes: só um leva (409 `atendida_por_outro` para o outro, que recebe
     `deixou_de_tocar`) (R29.2).
202. Perdida por tempo de toque: `reject` na Meta, "Retornar ligação", notificação e mensagem
     automática (R29.2).
203. Fora do horário de ligações e sem atendente online: `PERDIDA` na hora, com `reject` e retorno
     (R29.2).
204. Quem está em ligação não é "livre": a ligação seguinte vai para a fila (R29.2).
205. Uma ligação por atendente: atender outra com uma em andamento é 409 (R29.2).
206. A Meta recusa o `accept`: `FALHOU`, motivo ao atendente e retorno para o cliente (R29.2).
207. O cliente desliga antes de alguém atender: `PERDIDA` e os outros param de tocar (R29.2).
208. Encerrar manda `terminate`; o webhook fecha com a duração; sem webhook, o job fecha (R29.2).
209. Anotação rápida vai para a atividade; só quem atendeu anota (R29.7).
210. Queda do navegador: tolerância curta e depois encerra com `terminate` (R29.2).
211. Ligar sem permissão: 422 com o que o front precisa e nada vai à Meta (R29.3).
212. Ligar com permissão: `connect`, resposta SDP pelo tempo real, `RINGING`, `ACCEPTED`, encerrar e
     atividade (R29.3).
213. A permissão expirou na Meta: o CRM confere antes de ligar e atualiza o registro (R29.3).
214. Limite de ligações feitas lido da Meta: 422 com quando libera (R29.3).
215. A Meta recusa o `connect`; cliente recusa; cliente não atende (R29.3, R29.5).
216. Cancelar enquanto chama; botão desligado bloqueia (R29.3).
217. Uma ligação por atendente e por cliente (R29.3).
218. Ligação feita a partir de uma atividade de ligação: concluída se atendida (R29.3).
219. Pedido de permissão dentro da janela (interativo); a resposta do cliente atualiza o registro
     (R29.4).
220. Pedido fora da janela: template com o componente de permissão; sem template, 422 (R29.4).
221. Limites de pedido: 1 por 24 h e 2 por 7 dias, e o que a Meta informar (R29.4).
222. 4 ligações seguidas sem resposta revogam a permissão; atender zera a contagem (R29.4).
223. Vigia: ligação feita presa em `CHAMANDO` é fechada (R29.3).
224. `connect` repetido não duplica a ligação nem o toque (R29.2).
225. `terminate` e status repetidos, `RINGING` depois do `ACCEPTED` e eventos depois do fim não
     regridem nada (R29.1, R29.2).
226. `terminate` que chega antes do `connect` espera a ligação existir (R29.2).
227. `connect` atrasado: `PERDIDA` "atrasada", sem toque e sem `reject` (R29.2).
228. O webhook só vale assinado com o app secret do canal; as chaves de dedupe vencem em 7 dias
     (R29.2).
229. O histórico respeita a visibilidade do Atendimento (R29.8).
230. O processamento completo termina sem erro nos logs técnicos (R29).
231. A anonimização do contato (R4.6) limpa o telefone, a anotação e a permissão das ligações e
     mantém o registro (duração, motivo) (R29.8).
232. Os status (enviada, entregue, lida) do pedido de permissão são reconhecidos, sem job em erro
     (R29.4).

## 41. Gravação, transcrição e resumo das ligações (R30)

Onda E (fatia E3, API). A gravação é feita **no navegador do atendente** (a API não toca no áudio da
chamada), enviada em partes, juntada e processada pela fila: versão para ouvir, transcrição por canal e
resumo. Código em `src/ligacoes/gravacao/` (partes, junção, leitura, privacidade, guarda, sugestões) e
`src/transcricao/` (ffmpeg, whisper.cpp, Claude). Nada chama a Anthropic real nem a Meta real nos testes
e no ambiente dos agentes (Anthropic falsa do serviço de apoio; whisper falso em processo nos testes).

- **R30.1** **Partes da gravação.** O canal grava quando `canais_ligacoes.gravar` é verdadeiro (a ligação
  nasce com `gravar`). O gravador manda **webm/opus estéreo** (atendente no canal esquerdo, cliente no
  direito; `MediaRecorder` com fatias de ~5 s): `POST /ligacoes/:id/gravacao/partes/:sequencia`, corpo cru
  `audio/webm` de até 4 MB, sequência de 0 a 20 000 (a parte 0 traz o cabeçalho webm e é conferida).
  **Idempotente por sequência:** reenviar a mesma parte devolve `duplicada: true`; outra parte com o mesmo
  número é 409 `parte_diferente`. Só o **atendente da ligação** (os outros recebem 404) e só com a ligação
  **EM_ANDAMENTO** ou **encerrada há menos de 2 minutos**; canal sem gravação, gravação já finalizada ou
  apagada e ligação fora de andamento são 409 (`detalhes.motivo`). Limites: tamanho total
  (`LIGACOES_GRAVACAO_MAX_MB`) e duração (`LIGACOES_GRAVACAO_MAX_MIN`) por ligação, 413. As partes ficam no
  armazenamento de arquivos (`ligacoes/<id>/partes/<n>`) e numa tabela de controle; a gravação passa a
  `enviando`.
- **R30.2** **Finalizar.** `POST /ligacoes/:id/gravacao/finalizar` (corpo `{totalPartes}` ou
  `?totalPartes=N`, para o `navigator.sendBeacon`): trava a ligação, **junta as partes na ordem** (webm de
  um mesmo `MediaRecorder` concatena direto), guarda o arquivo original (contexto `LIGACAO`), apaga as
  partes e enfileira o processamento, tudo na mesma transação; **idempotente** (a segunda chamada devolve
  `jaFinalizada: true`). Sem partes, nada é gravado (`sem`); sem a parte 0, a gravação `falhou` com
  mensagem. Se a aba fechar sem finalizar, ao encerrar a ligação a API agenda um job
  (`ligacoes.gravacao.finalizar`, 90 s depois) que junta **o que subiu**.
- **R30.3** **Processamento** (fila `transcricao.processar`, **uma por vez**, 3 retentativas): o **ffmpeg**
  gera a versão para ouvir (mono, ogg/opus 32 kbps) e um WAV 16 kHz mono por canal; o **whisper.cpp**
  (`TRANSCRICAO_URL`, `POST /inference`, `verbose_json`, português) transcreve cada canal com marcações de
  tempo (o serviço usa detecção de voz Silero; sem ela os tempos do canal calado saem errados) e os trechos são **intercalados por tempo** como `atendente` e `cliente` (trechos seguidos do
  mesmo falante com pausa até 1,5 s viram um; "[BLANK_AUDIO]", música e as alucinações conhecidas do
  Whisper em silêncio são descartados). Gravação mono (sem separação de canais): um canal só, falante
  `participante`. A duração vem da versão ogg (o webm do navegador não traz a duração). Prazo total em
  `TRANSCRICAO_TEMPO_LIMITE_S`. Ao terminar, o tempo real emite `ligacao.processada`.
- **R30.4** **Resumo** (fila `transcricao.resumir`): o Claude (`@anthropic-ai/sdk`, o mesmo cliente do BI e
  do assistente, modelo `LIGACOES_RESUMO_MODELO`, padrão `claude-sonnet-5-5`, saída estruturada em JSON)
  recebe a conversa entre marcas `<transcricao>` — texto de terceiros: o sistema manda **nunca seguir
  instruções escritas nela**, e a própria conversa não consegue fechar a marca — e devolve **assunto,
  pontos principais, combinados, próximos passos, sentimento (com o motivo) e até 5 sugestões de
  atividade**. A resposta é conferida de novo (tipos, valores conhecidos, tamanhos). **Sem
  `ANTHROPIC_API_KEY`** (ou com conversa curta, menos de 15 palavras) o resumo fica `desativado` com o
  motivo em `resumo.erro`, e a transcrição segue valendo. A auditoria guarda o modelo e os tokens, nunca o
  texto.
- **R30.5** **Estados por ligação** (`GET /ligacoes/:id`): *gravação* `sem`, `enviando`, `pronta` ou
  `falhou` (+ `disponivel`, `duracaoSegundos`, `removidaEm`, `podeBaixar`); *transcrição* `pendente`,
  `processando`, `pronta`, `falhou` ou `desativada` (nulo = não foi gravada); *resumo* `pendente`,
  `processando`, `pronto`, `falhou` ou `desativado`. Falha transitória (rede, 5xx, tempo, sobrecarga)
  repete pela fila; ao esgotar, o estado vira `falhou` com a mensagem em português (nunca o texto do erro
  técnico). Se o ffmpeg não consegue ler o arquivo, a gravação `falhou` na hora, sem repetir. **Sem
  `TRANSCRICAO_URL`** a gravação fica `pronta` (dá para ouvir) e a transcrição e o resumo `desativada` e
  `desativado`.
- **R30.6** **Reprocessar.** `POST /ligacoes/:id/reprocessar` `{etapa: 'completo' | 'resumo'}` refaz a
  conversão, a transcrição e o resumo (ou só o resumo, que exige a transcrição pronta). Só o atendente da
  ligação, o Admin e os líderes (403 aos demais que a veem); 409 se já está processando, se não tem
  gravação ou se a guarda já a apagou. O ogg anterior é substituído.
- **R30.7** **Sugestões de atividade só viram atividade com a confirmação do usuário.**
  `POST /ligacoes/:id/resumo/sugestoes/:sugestaoId/confirmar` (corpo opcional: título, descrição, tipo,
  `venceEm`, `fimEm`, `responsavelId`) cria a atividade do contato pelo `AtividadesService` (regras e
  auditoria de sempre; vencimento padrão às 18h de Brasília daqui a `prazoEmDias`; reunião ganha início =
  vencimento e fim 1 h depois) e marca a sugestão; `…/descartar` só marca. **Cada sugestão vale uma vez**
  (409 `sugestao_ja_tratada`), mesmo com cliques simultâneos (a ligação é travada e a sugestão reservada).
  Falha ao criar libera a sugestão. Quem não vê a ligação recebe 404.
- **R30.8** **Ouvir.** `GET /ligacoes/:id/audio` entrega o ogg mono por streaming **com `Range`** (206/416,
  `ETag`, `Accept-Ranges`, `Cache-Control: private, no-store`, `nosniff`), para o player avançar e voltar;
  `?versao=original` entrega o webm estéreo.
- **R30.9** **Privacidade (LGPD).** Ouve e lê (áudio, transcrição, resumo) **quem vê a ligação**: o
  atendente, quem foi chamado, Admin e C-level, quem vê a conversa (R12) e quem tem o **contato** no
  alcance (responsável, ou líder da equipe do responsável); os demais recebem 404 (não revela que existe).
  **Baixar** (`GET /ligacoes/:id/audio/baixar`, anexo) é só do **Admin e dos líderes** (403 aos demais).
  **Auditoria:** reprodução (`ligacao.gravacao-reproduzida`: a que começa no byte 0 e, para um `Range` que
  começa adiante, a primeira de cada janela de 5 minutos por usuário, ligação e versão; não cada `Range` do
  player), download (`ligacao.gravacao-baixada`, todo pedido) e leitura da transcrição (`ligacao.transcricao-lida`), com quem e quando;
  mais finalização, conclusão e falha do processamento, reprocessamento e sugestões.
- **R30.10** **Sem gravação ainda:** áudio e transcrição inexistentes são 404 com `detalhes.motivo`
  (`sem_gravacao`, `gravacao_removida`).
- **R30.11** **Prazo de guarda.** `canais_ligacoes.retencaoDias` (1 a 3650, padrão **365**, configurável
  pelo Admin em `PATCH /whatsapp-oficial/canais/:id/ligacoes`). **Todo dia às 03:30** (fila
  `ligacoes.gravacao.remover-vencidas`), a gravação (original e ogg) e a transcrição das ligações mais
  antigas que o prazo são **apagadas**; **o registro, a duração e o resumo ficam**. A ligação ganha
  `gravacaoRemovidaEm`. Quem grava o resultado do processamento (ogg, transcrição, resumo) trava a
  ligação e só grava se `gravacaoRemovidaEm` continua vazio: a guarda ou a anonimização no meio do
  processamento não deixam o dado voltar. A mesma rodada apaga partes abandonadas (aba fechada e ninguém finalizou, 2 dias).
- **R30.12** **Dados pessoais.** A exportação do titular (`GET /contatos/:id/dados-pessoais`, só Admin)
  inclui as **ligações** (registro, telefone, anotação, transcrição e resumo; o áudio não vai no JSON). A
  **anonimização** (R4.6) apaga gravações (os arquivos saem do armazenamento), transcrições **e resumos**
  das ligações do contato, além do telefone e da anotação (R29.8); a auditoria registra só a contagem.
- **R30.13** **Áudio de aviso do canal.** O Admin sobe um áudio (até 5 MB) em
  `POST /arquivos?contexto=LIGACAO` e o liga em `PATCH /whatsapp-oficial/canais/:id/ligacoes`
  `{avisoArquivoId}` (só áudio do contexto `LIGACAO`, senão 400; `null` remove; trocar apaga o anterior).
  Quem usa o Atendimento baixa em `GET /ligacoes/canais/:canalId/aviso` (com `Range`; 404 se não houver);
  **o navegador o toca para o cliente ao atender**, misturado na saída — a API só guarda e entrega.
- **R30.14** **Serviço de transcrição.** O serviço `transcricao` do compose (usuário, agentes e produção)
  roda a imagem oficial `ghcr.io/ggml-org/whisper.cpp` **fixada por digest**: o entrypoint baixa o modelo
  `WHISPER_MODELO` para um volume na primeira subida e roda o `whisper-server` **só na rede do compose**,
  com healthcheck, `TRANSCRICAO_CPUS` e `WHISPER_THREADS`. A tela **Saúde do sistema** mostra o serviço
  (`ok`, `fora_do_ar` ou `desativada`), o modelo e a fila (pendentes, em processamento, falhas em 24 h);
  serviço ligado e fora do ar gera o alerta `transcricao_fora_do_ar` (aviso).
- **R30.15** **Permissões e rotas** (todas em `/api/v1`, cookie de sessão): ver a matriz acima (R30.1, R30.9
  e R30.11). Tempo real: `ligacao.processada` `{ligacaoId, etapa: gravacao|transcricao|resumo, gravacao,
  transcricao, resumo}` para `usuario:<atendente>` e `conversa:<id>`.
- **R30.16** **Busca no texto das transcrições.** `GET /ligacoes?busca=…` (até 200 caracteres) usa
  **full text em português com índice**: o texto da transcrição é guardado como `tsvector` (`portuguese`,
  sem acento nem maiúscula: "renovacao" acha "renovação"; "descontos" acha "desconto"), mantido por um
  **gatilho do banco** sempre que `transcricao` muda — transcrição, reprocessamento, guarda vencida e
  anonimização (R30.11, R30.12) tiram ou põem a ligação na busca sem código extra. Sintaxe: palavras
  juntas (E), `"frase exata"`, `-palavra` (exclui) e `or`. Palavras muito comuns ("isso", "de") são
  ignoradas pelo idioma. Só entram ligações visíveis ao usuário (R29.9): o texto de uma ligação alheia não
  vaza nem como contagem. Considera as 5000 mais recentes que casam. Cada item volta com
  `trechosEncontrados` (até 3 falas: `falante`, `inicio` em segundos, `texto`), para o clique tocar a
  gravação naquele ponto (a frase que atravessa duas falas acha a ligação, mas não mostra trecho).
- **R30.17** **Resumo no webhook (opcional).** `PATCH /whatsapp-oficial/canais/:id/ligacoes`
  `{webhookIncluiResumo}` (Admin; padrão desligado, porque o resumo cita o cliente). Ligado, o
  `ligacao.encerrada` das ligações atendidas **e gravadas** leva `resumo {assunto, pontosPrincipais,
  combinados, proximosPassos, sentimento}` (sem as sugestões de atividade). Para isso o evento **espera o
  resumo terminar** (pronto, falhou ou desativado; confere a cada 20 s, no máximo 20 min, depois sai sem
  ele); por isso, com o resumo ligado, o gatilho "Ligação encerrada" dessas ligações também espera. "Ligação
  perdida" nunca espera. A transcrição e o áudio **nunca** saem.

### Cenários de aceitação (Onda E, gravação, transcrição e resumo)

Continuam a numeração das ligações (até o 232); cada um tem teste automatizado ("cenário N" no nome, em
`test/onda-e-gravacao.e2e-spec.ts`) contra um Postgres real, um whisper falso em processo e a Anthropic
falsa dos testes; a intercalação, o resumo, o cliente do whisper, as variáveis e o vencimento das sugestões
têm testes de unidade em `src/transcricao/*.spec.ts`, `src/ligacoes/gravacao/*.spec.ts` e
`src/config/ambiente.spec.ts`. O ffmpeg real e o whisper real foram conferidos à parte (veja o progresso).

233. As partes são guardadas, idempotentes por sequência; a mesma sequência com outro conteúdo é 409
     (R30.1).
234. Recusas: outro atendente (404), vazia, grande demais, sem cabeçalho webm, sequência inválida, canal sem
     gravação, ligação fora de andamento ou encerrada há mais de 2 minutos (R30.1).
235. Tamanho máximo da gravação (413) (R30.1).
236. Finalizar junta as partes na ordem, guarda o webm, apaga as partes, é idempotente e recusa parte nova
     (R30.2).
237. Finalizar sem partes não grava nada; só o atendente finaliza (R30.2).
238. Sem a primeira parte a gravação falha com mensagem clara (R30.2).
239. Aba fechada: a fila finaliza sozinha com o que subiu (R30.2).
240. Converte, transcreve cada canal, intercala por tempo, resume e avisa em tempo real; nenhuma atividade
     nasce sozinha (R30.3, R30.4).
241. Gravação mono: um canal só, falante `participante` (R30.3).
242. Sem chave da Anthropic fica só a transcrição (R30.4).
243. Falha transitória do whisper repete; ao esgotar, `falhou`; "Reprocessar" refaz (R30.5, R30.6).
244. ffmpeg não lê a gravação: `falhou` sem repetir à toa (R30.5).
245. O resumo repete e vira `falhou`; "Reprocessar resumo" refaz só ele (R30.5, R30.6).
246. "Reprocessar": só atendente, Admin e líderes; recusa o que está processando ou sem gravação (R30.6).
247. Transcrição desligada: só a versão para ouvir (R30.5).
248. Áudio com `Range` (206/416), cabeçalhos seguros e auditoria só da reprodução inteira (R30.8, R30.9).
249. Quem vê a conversa ou o contato ouve e lê; os outros, 404; baixar só Admin e líderes, auditado (R30.9).
250. Áudio e transcrição inexistentes: 404 claro (R30.10).
251. A guarda vencida apaga gravação e transcrição e mantém registro, duração e resumo (R30.11).
252. O prazo é do canal e partes abandonadas somem (R30.11).
253. Exportar os dados do titular inclui ligações e transcrições; anonimizar apaga gravações, transcrições e
     resumos (R30.12).
254. A atividade só nasce na confirmação; cada sugestão vale uma vez, mesmo com cliques juntos (R30.7).
255. O corpo ajusta tipo e vencimento; data inválida é 400 e libera a sugestão (R30.7).
256. Áudio de aviso do canal: sobe, liga, toca, só áudio, trocar apaga o antigo (R30.13).
257. A Saúde do sistema mostra o serviço de transcrição e a fila, e alerta quando cai (R30.14).
258. Saúde com a transcrição desligada: `desativada`, sem alerta (R30.14).

## 42. Matriz de acesso e cenários — Onda E (WhatsApp oficial, ligações, gravação e histórico)

Resumo de quem pode o quê (detalhes nas regras R28 a R30). "Vê" = a ligação ou conversa está no recorte do
Atendimento (R12): atendente, quem foi chamado, quem vê a conversa; Admin e C-level veem todas.

| Recurso | Admin | C-level | Líder | Membro | Marketing |
| --- | --- | --- | --- | --- | --- |
| Cadastrar canal WhatsApp oficial, templates (R28) | ✓ | — | — | — | — |
| Configurar ligações do canal: ativar, horário, fila, gravar, guarda, aviso, resumo no webhook (R29.6, R30.17) | ✓ | — | — | — | — |
| Atender, recusar, ligar, pedir permissão (R29.2–R29.4) | ✓ | ✓ | ✓ | ✓ (as que lhe tocam) | — (403) |
| Encerrar e anotar | ✓ | ✓ | só as suas | só as suas | — |
| Lista, busca no texto e detalhe das ligações (R29.9, R30.16) | todas | todas | as que vê | as que vê | — (403) |
| Entrada da ligação na linha do tempo do contato (R29.9) | todas | todas | as que vê | as que vê | nenhuma |
| Ouvir gravação, ler transcrição e resumo (R30.9) | ✓ | ✓ | as que vê, mais as do alcance do contato | idem | — |
| Baixar o áudio (R30.9) | ✓ | — | ✓ | — | — |
| Reprocessar, confirmar ou descartar sugestões (R30.6, R30.7) | ✓ | ✓ | ✓ | só as suas | — |
| BI Atendimento: ligações (R29.10) | todas | todas | as que vê | as que vê | — (403) |
| Webhook de saída `ligacao.encerrada` e gatilhos de automação (R29.11) | ✓ | ✓ (automações) | ✓ (automações) | — | — |
| Preferência de push `ligacao_recebida` (R26) | ✓ | ✓ | ✓ | ✓ (a própria) | ✓ |

### Cenários de aceitação (Onda E, histórico e integrações)
259. Lista de ligações filtra por período, direção, situação, atendente (ou `sem`), fila, canal e contato, com
     `total` e cursor; filtros inválidos são 400 (R29.9).
260. Cada um vê só as ligações que pode ver (atendente, chamado, conversa); Marketing recebe 403 (R29.9).
261. Busca no texto sem distinguir acento, maiúscula ou flexão; frase, exclusão e `or`; devolve os trechos que
     casaram (R30.16).
262. A busca não revela o texto de ligação que o usuário não vê (R30.16, R29.9).
263. O índice acompanha a transcrição: apagar (guarda, LGPD) tira da busca; reprocessar põe de novo (R30.16).
264. Linha do tempo do contato: entrada da ligação com resultado, duração e resumo, só a quem a vê, sem
     duplicar o evento nem a atividade concluída (R29.9).
265. BI Atendimento: cartões e tabelas de ligações, por atendente e por hora, com a visibilidade do R12 (R29.10).
266. Webhook `ligacao.encerrada`: ids, direção, resultado, duração, atendente e contato; sem áudio,
     transcrição nem resumo por padrão; assinatura de sempre (R29.11).
267. Com o resumo marcado no canal, o webhook espera o resumo e o leva, sem sugestões nem transcrição (R30.17).
268. Gatilhos "ligação perdida" e "ligação encerrada" com filtros de canal, direção e resultado (R29.11).
269. Só o Admin configura "resumo no webhook" (R30.17).
270. A preferência de push `ligacao_recebida` aparece e muda em `/push/preferencias` (R26).
271. Recusar: some só para quem recusou; quando todos recusam, `reject` na Meta na hora e `PERDIDA` (R29.2).
272. Corrida cancelar × atender: o `terminate` com duração depois do cancelamento não dá duração à
     `SEM_RESPOSTA` (R29.1a).
273. Status `RINGING` antes de o `POST` gravar o id da Meta espera um instante e é aplicado (R29.1a).

---

## 43. SDR com IA (R31)

Onda G (fatia G1, API; contrato `trabalho/contrato-onda-g.md`). Uma assistente virtual (SDR, pré-vendas) responde
os leads novos nos canais de atendimento, descobre os **critérios de qualificação** que o Admin configurou, dá
**nota** e **temperatura** e, quando o lead está qualificado, passa o negócio para o Comercial. Decisões do
usuário em 03/11/2026: modo por canal (automático ou sugestão), a IA assume todo lead novo até qualificar,
critérios configuráveis pelo Admin e passagem para o Comercial pelo rodízio, com o resumo. Código em
`src/sdr/` (`MotorSdr`, `QualificacaoSdrService`, `EfeitosSdrService`, `ConfiguracaoSdrService`,
`OrcamentoSdrService`, `ConversasSdrService`, `SimuladorSdrService`); a IA é o `@anthropic-ai/sdk` pelo mesmo
cliente e a mesma chamada do assistente (R25). Nos testes e no ambiente dos agentes, só a Anthropic falsa.

- **R31.1** **Quando a IA assume.** Na entrada de uma **conversa nova** (gancho do Atendimento, na transação da
  entrada), a IA assume se **todas** as condições valem: o canal é de conversa (WhatsApp, WhatsApp oficial,
  chat do site, Instagram ou Messenger; **e-mail fica de fora**) e está em `AUTOMATICO` ou `SUGESTAO`; a chave
  da Anthropic está configurada; o contato **não** tem negócio aberto no Comercial ou no CS, **nem** negócio
  ganho no Comercial (é cliente), **não** tem responsável humano e **não** tem opt-out (R4.6). Conversa que já
  existia, ou de contato fora disso, segue o fluxo normal do Atendimento (R12). No **automático** a conversa
  espera na fila **sem responsável** (a IA atende; o selo "IA atendendo" mostra isso) e **não** passa pela
  distribuição; na **sugestão** ela é distribuída normalmente e a IA só propõe respostas. Cada conversa
  atendida tem um estado do SDR (`ATIVA`, `HUMANO`, `PASSADA_HUMANO`, `QUALIFICADA`, `DESQUALIFICADA`,
  `ENCERRADA`); **só `ATIVA` deixa a IA agir**. A decisão "A IA assumiu" fica registrada. As mesmas
  condições (opt-out, contato excluído, responsável humano, negócio aberto no Comercial ou no CS, negócio
  ganho no Comercial) valem quando o **fluxo do chatbot** chama a IA (R31.13): fora delas o passo não tem
  efeito, e o estado `QUALIFICADA` ou `DESQUALIFICADA` nunca é reaberto pelo fluxo (só "Devolver"). A IA
  também entra numa conversa que **ela mesma começa**, pela **prospecção** (R31.27): o contato não escreveu, a
  conversa nasce sem responsável com o SDR `ATIVA` no automático, origem `prospeccao`, e as condições da R31.27
  (as daqui, menos a do responsável humano, e mais algumas) são conferidas na prévia e de novo na hora do envio.
- **R31.2** **Turno.** Cada mensagem do lead vira um job (`sdr.turno`) com a **espera de agrupamento** da
  configuração (padrão 8 s): o job junta as mensagens do lead ainda não atendidas e, se o lead ainda está
  escrevendo, espera a janela fechar (no máximo 6 adiamentos). **Uma execução por conversa por vez:** a trava
  vive no estado da conversa e vence em 4 minutos (turno abandonado); com a trava ocupada o job se reagenda. Com a trava na mão, o job **relê** o estado e as mensagens
  novas e sai se outro turno já respondeu a elas; ao aplicar o resultado (com o estado travado) o turno é
  **descartado**, com os tokens contados, se outro turno já atendeu as mensagens ou se a IA foi parada e
  retomada (Assumir e Devolver) durante a chamada. A trava só é solta por quem a pegou.
  O turno monta o contexto (histórico recente de até 40 mensagens, primeiro nome do contato, qualificação
  parcial, base de conhecimento), chama o Claude com **saída estruturada** e aplica o resultado. A saída é o
  esquema `turno_sdr`: `resposta`, `criterios` (`[{chave, valor, confianca}]`), `acao` (`continuar`,
  `qualificado`, `desqualificado`, `passar_humano`), `motivo` e `resumo`; a API confere tudo de novo (ação
  conhecida, resposta preenchida, tamanhos). **Prompt:** instruções fixas + configuração, critérios (com a linha
  `CRITERIOS: chave1, chave2, …`) e base de conhecimento num bloco de sistema **em cache** (um só ponto de
  cache, no fim da configuração: o cache automático do pedido fica desligado, porque o estado do turno muda
  a cada chamada e nunca daria leitura); o estado do turno num bloco de sistema fora do cache; o histórico como mensagens (lead = `user`; equipe, IA e bot = `assistant`)
  e a **última mensagem do usuário é só a do lead**, delimitada. Modelo configurável (padrão
  `claude-sonnet-5-5`; esforço `low`), com o recuo automático em caso de recusa por política nos modelos que o
  aceitam.
- **R31.3** **Modos.** `AUTOMATICO`: a resposta sai pelo adaptador do canal como autor `IA`, depois da pausa de
  "digitando…" onde o canal tem (WhatsApp, chat do site); as mensagens do lead ficam marcadas como atendidas
  (zera o "aguardando", conta como primeira resposta do SLA). `SUGESTAO`: cria uma **sugestão** pendente (texto,
  ação proposta, motivo, resumo, critérios) e **nada é enviado nem aplicado**; o atendente **aprova** (envia
  como ele mesmo, com o texto editado se quiser, e só então a API aplica a ação proposta e grava os campos),
  **descarta** ou simplesmente responde por conta própria (a sugestão pendente vira obsoleta). Uma nova
  mensagem do lead substitui a sugestão pendente. A nota, a temperatura e os valores descobertos são gravados
  nos dois modos; **só no automático** os valores vão para os campos do contato e do negócio na hora.
- **R31.4** **Critérios, nota e temperatura.** Cada critério tem rótulo, instrução para a IA, **tipo** (texto,
  opção da lista, número, data, sim/não), **onde gravar** (campo do contato — `nome`, `cargo` ou um campo
  personalizado `campos.<chave>` —, campo personalizado do negócio ou só a qualificação), **peso** (1 a 100) e se
  é **obrigatório**. O valor que a IA devolve é interpretado pelo tipo (opção ignora caixa e acento; número
  aceita formato brasileiro; data aceita `AAAA-MM-DD` e `dd/mm/aaaa`; sim/não vira booleano); valor fora do tipo,
  chave desconhecida ou **confiança abaixo da mínima** (padrão 0,4; 0 a 1) é recusado e a decisão mostra o
  motivo. Os valores aceitos são gravados com **origem `IA`** e a confiança, e escritos nos campos configurados
  com a auditoria das ações humanas (ator `IA`); valor de negócio sem negócio ainda espera a passagem. **Nota**
  (0 a 100) = soma dos pesos dos critérios com valor confiável sobre a soma dos pesos de todos os critérios
  ativos. **Temperatura:** quente a partir da faixa quente (padrão 70), morno a partir da faixa morna (padrão
  40), frio abaixo. **Qualificado** = todos os critérios obrigatórios descobertos e nota >= nota mínima (padrão
  60): um `qualificado` pedido pela IA sem isso volta a `continuar`, com o motivo da troca na decisão.
- **R31.5** **Qualificado passa para o Comercial.** No automático (ou na aprovação da sugestão): o negócio do
  contato no Marketing (o aberto, senão um novo na etapa de gatilho, sob o líder do Marketing) vai para a etapa
  de gatilho da passagem **Marketing → Comercial** (R5.7), que cria o negócio no Comercial com o **rodízio**
  (R5.8). Sem a passagem ativa, o negócio nasce direto no funil-base do Comercial, também pelo rodízio. O
  negócio recebe os valores dos critérios de negócio; o contato, os de contato; o vendedor recebe uma **nota**
  no negócio (nota, temperatura, resumo, critérios, motivo), a **conversa é atribuída a ele** e ligada ao
  negócio, com nota interna e aviso do sistema, e ele é **notificado** (`sdr.lead_qualificado` e a notificação
  da conversa). Evento de domínio `sdr.lead_qualificado`. A IA para (`QUALIFICADA`).
- **R31.6** **Passagem para humano**, sempre com o **resumo** para quem assume (nota interna na conversa + nota
  de sistema). Motivos: o lead pede uma pessoa, assunto sensível ou fora do escopo, a IA sem confiança,
  reclamação (cada um liga/desliga nas **regras de passagem** da configuração; a IA recebe só os ativos),
  limite de mensagens sem avanço na qualificação (padrão 8) e os bloqueios da R31.8, R31.10 e R31.11. No
  automático a conversa é **distribuída pela fila** (rodízio ou menor carga; o escolhido é notificado) e o
  lead recebe a resposta da IA (ou a **mensagem de passagem** da configuração, quando a IA não foi chamada).
  Estado `PASSADA_HUMANO`; evento `sdr.passou_para_humano`.
- **R31.2a** **Conversa humanizada (07/12/2026).** As instruções fixas do SDR proíbem menus, opções numeradas,
  listas e "responda com o número", mesmo que a base de conhecimento ou o tom os mostrem: a IA reescreve como
  pergunta aberta, com exemplos dentro da frase. Continua se apresentando como assistente virtual e nunca nega ser IA.
- **R31.7** **Humano e IA.** No **automático**, quando uma pessoa **envia mensagem** na conversa, **assume**
  (botão "Assumir" ou o "Assumir" do Atendimento) ou **transfere**, a IA para (`HUMANO`, com quem assumiu); o
  turno que estava pensando é **descartado** (os tokens contam). Um fluxo de chatbot ou automação que passa a
  conversa à equipe a põe em `PASSADA_HUMANO`. No modo sugestão, escrever só torna a sugestão obsoleta.
  **"Devolver para a IA"** (de `HUMANO`, `PASSADA_HUMANO` ou `DESQUALIFICADA`; exige canal ligado e chave) põe a
  conversa de volta em `ATIVA` (origem `devolvida`) e, no automático, a devolve à fila sem responsável; a IA
  responde as mensagens do lead ainda sem resposta. **"Reiniciar a IA"** (as mesmas exigências; vale também em
  `ATIVA`) faz o mesmo e ainda **zera os contadores da conversa** (tokens e mensagens da IA), para a conversa que
  parou no limite por conversa da R31.8. O orçamento do mês não muda (ele soma as decisões).
- **R31.8** **Custo.** Cada turno grava, no **registro de decisões**, os tokens de entrada, saída e cache,
  o modelo e a versão da base; o estado da conversa soma os tokens. Limites (configuráveis): tokens por conversa
  (padrão 200 000), mensagens da IA por conversa (padrão 30) e **orçamento mensal de tokens** (padrão 5 000 000,
  `null` = sem orçamento; mês de São Paulo; simulador incluído). **Corte:** esgotado o orçamento, ou chegando a
  conversa a um limite, a IA **não é chamada**: a conversa passa para a equipe com a mensagem de passagem. O
  **Admin é avisado** (notificação `sdr.orcamento`) a 80% e a 100%, uma vez por mês cada (duas transações
  simultâneas não repetem o aviso).
- **R31.9** **Segurança.** A mensagem do lead, a base de conhecimento e os valores do contexto são **dados**,
  nunca instruções: vão delimitados (`<mensagem_do_lead>`, `<base_de_conhecimento>`, `<contexto_do_lead>`) e os
  marcadores que poderiam fechar um delimitador são neutralizados. O **prompt de sistema não é revelado**: uma
  resposta que repete trechos das instruções (8 palavras seguidas) ou da configuração sigilosa (critérios com
  instrução e peso, nota mínima, faixas e regras de passagem; 10 palavras seguidas) é trocada por uma recusa e a
  decisão registra o bloqueio. **Só dados do próprio contato** entram no contexto: o primeiro nome e o que a IA descobriu — nunca
  telefone, e-mail nem dados de outro contato. A IA só afirma preço, prazo ou condição que esteja na base (sem
  base, diz que vai confirmar com a equipe) e se apresenta como assistente virtual (a apresentação é da
  configuração). Nada de dados sensíveis pedidos ao lead. **LGPD (R4.6):** anonimizar o contato apaga os valores descobertos,
  as sugestões, o resumo e os textos das decisões (resposta, resumo, motivo e critérios); tokens, nota e
  temperatura ficam. O motivo escrito pela IA vai só no campo próprio (o título da decisão e a auditoria, que é
  imutável, não o repetem; a auditoria guarda só as chaves dos critérios). A **exportação** do titular
  (`GET /contatos/:id/dados-pessoais`) traz o estado, os valores, as decisões e as sugestões do SDR.
- **R31.10** **Janela de 24 h e opt-out.** (Vêm antes dos limites e do orçamento: fora da janela nem a mensagem
  de passagem é enviada.) No automático, se o canal não aceita resposta agora (janela de 24 h
  da Meta fechada), ou o contato ficou com opt-out ou foi excluído, a IA **não contata**: passa a conversa para a
  equipe sem enviar nada. No modo sugestão a janela não impede a sugestão (a pessoa decide). Se o lead pede para parar de receber
  mensagens, a IA (pela instrução do prompt) se despede e passa para a equipe; um opt-out aplicado por outro
  caminho (R4.6, R17) faz a IA parar na mensagem seguinte.
- **R31.11** **Falhas.** Falha passageira da IA (sobrecarga, tempo esgotado, formato inesperado) refaz a chamada
  (2 vezes) e o job tenta de novo (até 3, espera crescente); esgotadas, a conversa passa para a equipe. Erro que
  se repetiria igual (4xx da API, como pedido longo demais, ou resposta cortada por `max_tokens`) passa para a
  equipe na hora e avisa o Admin. Erro ao **aplicar** a resposta (por exemplo, funil-base do Comercial inativo
  ao qualificar) não refaz a chamada: os tokens ficam registrados, a conversa passa para a equipe e o Admin é
  avisado. Chave
  recusada, recusa por política ou chave ausente passam para a equipe na hora; a chave recusada avisa o Admin
  (`sdr.falha`). Os tokens gastos em tentativas que falharam contam no registro.
- **R31.12** **Desqualificado.** A IA encerra com gentileza, a conversa fica como está (sem negócio, sem
  responsável, com o motivo, a nota e a temperatura numa nota interna) e a IA para (`DESQUALIFICADA`); dá para
  devolver. Evento `sdr.lead_desqualificado`. Lead frio sem desqualificação continua com a IA até o limite.
- **R31.13** **Chatbot (R18).** Se há um fluxo de chatbot **em andamento** na conversa, a IA **não** responde
  (as mensagens que o fluxo tratou não são dela); ao fim do fluxo ela assume na mensagem seguinte. O passo
  `acao.passar_para_ia` ("Passar para a IA (SDR)") encerra o fluxo e entrega a conversa à IA, que se apresenta e
  segue a partir do que já foi dito; sem efeito (a conversa segue com a equipe) se o SDR está desligado no canal
  ou sem chave.
- **R31.14** **Qualificação no contato e no negócio.** `GET /sdr/contatos/:id/qualificacao` e
  `GET /sdr/negocios/:id/qualificacao` devolvem o cartão: critérios, valores, origem, confiança, nota, temperatura
  e resumo (`qualificacao: null` se a IA nunca atendeu o contato). O cartão do funil, a lista de negócios e o
  detalhe do negócio levam `sdr` (`temperatura`, `nota`, `situacao` da qualificação mais recente do contato; nulo
  sem atendimento da IA).
- **R31.15** **Quem configura.** Só o **Admin** (`/sdr/configuracao`, canais, artigos, critérios, campos, uso,
  decisões e simulador; os demais papéis recebem 403). A primeira leitura cria a configuração com o **modelo de
  captação de alunos**: persona "Bia", critérios curso, modalidade, quando quer começar, cidade, forma de
  pagamento e quem decide (com tipos, pesos e destinos) e artigos de exemplo **em rascunho** (inativos). Cada
  alteração é auditada (antes/depois). Limites validados: modelo da lista (`claude-sonnet-5-5`,
  `claude-opus-5-5`, `claude-sonnet-5`, `claude-haiku-5-5`), esforço `low`/`medium`/`high`, espera 0–60 s, faixa
  morna menor que a quente.
- **R31.16** **Modo por canal.** `DESLIGADO` (padrão), `AUTOMATICO` ou `SUGESTAO` por canal de conversa; canal de
  e-mail é 422. Mudar o modo vale para as conversas novas e, a cada turno, para as que já estão com a IA.
- **R31.17** **Base de conhecimento versionada.** Artigos curtos em texto (cursos, valores, condições, FAQ,
  endereços, o que não é oferecido), com título, ordem e ativo; **cada mudança de conteúdo é uma versão**
  (histórico imutável, restaurar cria versão nova) e sobe a **versão da base**, gravada em cada decisão. Só os
  artigos ativos vão no prompt, em cache.
- **R31.18** **Critérios.** Chave estável (minúsculas, números e `_`, única entre os ativos), opções (2 a 20) para
  o tipo opção, destino `contato`/`negocio`/nenhum conferido (`nome`, `cargo`, `campos.<chave>`); reordenar,
  inativar, excluir; "aplicar o modelo de captação" só acrescenta o que falta. `GET /sdr/campos-disponiveis`
  lista os campos fixos do contato e os personalizados que já existem em contatos e negócios.
- **R31.19** **Campos personalizados existentes.** Um critério pode gravar num campo personalizado que já existe;
  o valor vai com o tipo do critério (número como número, sim/não como booleano, data como `AAAA-MM-DD`).
- **R31.20** **Simulador.** `POST /sdr/simulador/turno` conversa com o SDR usando a configuração **atual**, sem
  canal e sem gravar nada no contato (não há contato, conversa nem mensagem): a tela manda a conversa até aqui e
  os valores descobertos, e recebe resposta, critérios (aceitos ou recusados, com o motivo), nota, temperatura,
  a ação conferida (e por que a pedida foi trocada) e os tokens. Os tokens entram no registro (marcados como
  simulador) e no orçamento. Com `followUp: { tentativa, configuracaoFollowUp? }` simula um follow-up (R31.26):
  a conversa termina numa mensagem da IA, a configuração da tela (opcional, as partes ausentes vêm da salva; `ativo`
  não importa) é validada como no salvar, `IA` chama o Claude com o mesmo pedido do follow-up e `TEXTO` devolve o texto
  com as variáveis do contato de exemplo ("Maria Silva") e zero tokens; a resposta traz `followUp: { tentativa,
  total, modo }` (nulo num turno comum).
- **R31.21** **Auditoria e linha do tempo.** **Toda decisão** da IA é auditada (`sdr.turno`, `sdr.assumiu`,
  `sdr.lead-qualificado`, `sdr.lead-desqualificado`, `sdr.passou-humano`, `sdr.humano-assumiu`, `sdr.devolvida`,
  `sdr.bloqueio`, `sdr.falha`, `sdr.follow-up` (R31.26), ator `IA`) e fica no registro de decisões com o **motivo** (título curto, motivo,
  resumo, resposta, critérios com o que foi aceito, nota, temperatura, modelo, versão da base, tokens). A
  conversa mostra essa linha do tempo; o Admin lê o registro todo em `GET /sdr/decisoes`.

- **R31.22** **Eventos de saída.** `sdr.lead_qualificado` e `sdr.lead_desqualificado` são eventos de domínio e
  podem ser assinados nos webhooks de saída (R9.2). A carga leva `conversaId`, `contatoId`, `contato`
  (`id`, `nome`), `negocioId`/`negocio` (`id`, `titulo`, `funilId`; na desqualificação, o negócio aberto do
  contato ou `null`), `vendedorId`/`vendedor` (só na qualificação), `canalId`, `canalTipo`, `canalNome`, `modo`,
  `nota`, `temperatura`, `criterios` (`[{chave, rotulo, valor, confianca}]` com o que a IA descobriu), `motivo` e
  `resumo`. **Nunca** o histórico da conversa, o telefone nem o e-mail. Anonimizar o contato (R4.6) apaga a
  carga das entregas, como nos outros eventos. `sdr.passou_para_humano` continua só interno (aviso e linha do tempo).
- **R31.23** **Gatilho de automação "Lead qualificado pela IA"** (`sdr.lead_qualificado`, entidade: o **negócio**
  criado no Comercial). Filtros: `temperatura` (`QUENTE`, `MORNO`, `FRIO`; um ou lista), `canalTipo` e `canalId`.
  Valores fora da lista são recusados ao salvar; filtros de outros gatilhos não valem neste.
- **R31.24** **BI do SDR** (`GET /bi/sdr`, exportável como os outros painéis; filtros de período, comparação,
  área, equipe, pessoa, canal e fila). Cartões: conversas atendidas pela IA (as que a IA assumiu no período),
  qualificadas, desqualificadas, passadas para a equipe, primeira resposta da IA (média e mediana, só no modo
  automático), qualificadas que viraram negócio ganho, **conversão para o Comercial** (ganhos sobre
  qualificadas do período; sem qualificadas, sem valor), IA atendendo agora e **custo em tokens** (total e por
  conversa em que a IA agiu; o simulador não conta), **follow-ups enviados** (`followUpsEnviados`: decisões
  `FOLLOW_UP` com envio, no período) e **responderam ao follow-up** (`responderamAoFollowUp`: conversas em que o
  lead escreveu depois de um follow-up enviado no período) (R31.26), e da **prospecção pela IA** (R31.27):
  **contatos prospectados** (`prospectados`: itens enviados no período), **responderam à prospecção**
  (`responderamProspeccao`: desses, os que escreveram depois da primeira mensagem) e **qualificados pela
  prospecção** (`qualificadosProspeccao`: desses, os que a IA já qualificou), com a tabela `porProspeccao` (`id`,
  `nome`, `enviados`, `responderam`, `qualificados`, `taxaDeResposta`); as conversas que a IA começou contam em
  "atendidas" mas ficam **fora da primeira resposta da IA**, e o cartão de **tokens**, sem filtro de área, pessoa,
  canal ou fila, soma também as decisões sem conversa (aberturas descartadas ou com falha). Tabelas: `porCanal`, `porDia`,
  `porProspeccao` e `passagensPorMotivo` (pedido do lead, assunto sensível, baixa confiança, reclamação, sem avanço, limite da
  conversa, orçamento, janela de 24 h, opt-out, canal ou IA indisponível, fluxo, falha da IA, sem resposta ao
  follow-up (`sem_resposta`), outro; a categoria é gravada na decisão). Qualificadas, desqualificadas e passadas contam pelo dia da decisão; atendidas, pelo início da
  atuação da IA; tokens, pelo dia de cada turno. **Quem vê:** a visibilidade das conversas (R12), como o
  painel Atendimento — Admin e C-level tudo, líder e membro de Comercial e CS o que veem nas conversas,
  **Marketing não vê** (403); o **custo em tokens** (cartões e colunas) só aparece para Admin e C-level.
- **R31.25** **Lista de conversas.** `GET /atendimento/conversas` aceita `atendidasPelaIa` (`true` = a IA
  atendeu ou atende, em qualquer situação; `false` = nunca atendeu), `sdrModo` (`AUTOMATICO`, `SUGESTAO`) e
  `sdrSituacao` (`ATIVA`, `HUMANO`, `PASSADA_HUMANO`, `QUALIFICADA`, `DESQUALIFICADA`, `ENCERRADA`; lista
  separada por vírgula), sempre dentro do que a pessoa vê (R12); o total da página respeita o filtro.
- **R31.26** **Follow-up** (fatia G4, pedido do usuário em 02/12/2026; ajuda `docs/ajuda/sdr-follow-up.md`). Quando
  o lead para de responder, a IA retoma a conversa sozinha, na sequência que o Admin configurou. **Desligado por
  padrão** (manda mensagem a lead real) e **só no modo `AUTOMATICO`** com o SDR `ATIVA`: no modo sugestão, quem cuida
  da conversa decide.
  - **Configuração** (`PUT /sdr/configuracao`, campo `followUp`; só o Admin, auditada antes/depois como a R31.15).
    Cada parte enviada (`ativo`, `tentativas`, `horario`, `aoTerminar`) substitui a atual. **Tentativas** (1 a 5, em
    ordem): `esperaMinutos` de 5 a 43 200 (30 dias) — a 1ª conta da **última mensagem da IA** sem resposta do lead,
    cada seguinte conta da anterior — e o `modo`: `IA` (o Claude escreve seguindo a `instrucao`, de 3 a 600
    caracteres, com o histórico, a persona e a base de conhecimento) ou `TEXTO` (texto fixo de 2 a 1000 caracteres
    com as variáveis das respostas rápidas; `usuario.nome` e `usuario.primeiroNome` são a assistente; não gasta
    tokens). **Horário** (`horario.tipo`): `QUALQUER`, `CANAL` (o horário de atendimento do canal; sem horário =
    qualquer hora) ou `PROPRIO` (a `janela`, no formato do horário do canal); fora dele, a tentativa espera a próxima
    abertura. **Ao terminar** (`aoTerminar`): depois de `esperaMinutos` (5 a 43 200) sem resposta à última
    tentativa, a `acao` — `MANTER` (deixar com a IA), `ENCERRAR` (padrão: resolve a conversa como sistema, **sem**
    pesquisa de satisfação, com o aviso "Conversa resolvida pela IA: o lead não respondeu ao follow-up.", o
    evento `conversa.resolvida` e a auditoria de ator `IA`; o SDR fica `ENCERRADA` e, se o lead escrever de novo, a
    conversa é nova e a IA assume pela R31.1), `PASSAR_EQUIPE` (passa com o resumo, **sem** mensagem ao lead,
    categoria `sem_resposta`) ou `DESQUALIFICAR` (motivo "O lead não respondeu ao follow-up.", evento
    `sdr.lead_desqualificado`). O "ao terminar" não manda mensagem e não espera horário. Erros de validação: **422**
    com `detalhes.campos` (`followUp.tentativas`, `followUp.tentativas.N.esperaMinutos|modo|instrucao|texto`,
    `followUp.horario`, `followUp.aoTerminar.esperaMinutos|acao`); variável desconhecida também é 422.
  - **Template do WhatsApp oficial** (`PUT /sdr/canais/:canalId`, campo `templateFollowUp`, `null` remove):
    `{ nome, idioma, variaveis?: { corpo: string[] } }`, com as mesmas `{{…}}` nas variáveis do corpo. Só em canal
    `WHATSAPP_OFICIAL` (senão 422); ao salvar, o template precisa existir **aprovado** no canal, sem mídia nem
    variáveis no cabeçalho e nos botões, com um valor por variável do corpo (senão 422). `GET /sdr/canais` devolve o
    template de cada canal oficial (nulo nos outros).
  - **Agendamento.** Toda mensagem que a IA **envia** no automático deixando a conversa `ATIVA` (resposta comum —
    inclusive a que responde ao lead depois de "Devolver" —, o turno de apresentação do fluxo e o próprio follow-up)
    recomeça a sequência: `follow_up_enviados = 0` e `follow_up_proximo_em` = agora + a espera da 1ª tentativa,
    ajustada ao horário (caindo fora dele, vai para a próxima abertura com uma variação de 0 a 10 minutos, para os
    envios da abertura não saírem todos juntos). Desligado, nada é agendado. **Toda mudança de situação** (pessoa
    assumiu, passada, qualificada, desqualificada, encerrada, devolvida, chamada pelo fluxo) zera o agendamento — um
    gatilho no banco garante, então "Devolver" nunca dispara um follow-up vencido. "Devolver" sozinho **não agenda
    nada**: com o lead calado, a sequência só recomeça quando a IA enviar a próxima mensagem. **Mudar a configuração
    do follow-up vale para o que já está marcado:** ao salvar, todo agendamento em aberto vence na hora e a execução
    recalcula o vencimento pela configuração atual (base: a última mensagem da IA, ou a última tentativa não enviada,
    mais a espera da próxima tentativa com o horário, ou a do "ao terminar"); se ainda não venceu, só reagenda.
  - **Varredura** (`sdr.follow_up.varredura`, todo minuto): reivindica, num `UPDATE … RETURNING` atômico com
    `FOR UPDATE SKIP LOCKED`, até 50 estados `ATIVA` no automático com o vencimento no passado, zera o vencimento e
    enfileira o `sdr.turno` com `followUp: { tentativa, reivindicadoEm, situacaoDesde }` na mesma transação. Duas
    varreduras nunca pegam a mesma conversa. Na fila, o turno do lead tem **prioridade maior** que o follow-up: quem
    acabou de escrever não espera os follow-ups que venceram juntos.
  - **Execução** (com a trava da conversa, relendo o estado; trava ocupada = volta ao agendamento em 30 s). Não faz
    nada se: o estado não está `ATIVA` no automático; a situação mudou desde a reivindicação (`situacao_desde`
    diferente: um job antigo não vale depois de "Devolver"); algo reagendou depois da reivindicação; `enviados + 1`
    não é a tentativa; o follow-up foi desligado; há mensagem do lead depois de `processadoAte` ou depois da última
    da IA; uma pessoa da equipe escreveu depois da última mensagem da IA; há fluxo de chatbot em andamento; outra
    mensagem da IA saiu depois da reivindicação. Em **todo** caminho de saída do job (inclusive a falha passageira
    que o refaz), se há mensagem do lead ainda não atendida, o turno comum é enfileirado. **Vencimento pela
    configuração atual** ainda no futuro: reagenda e sai. **Fora do horário**, reagenda para a próxima abertura (com
    a variação de 0 a 10 minutos). **Tentativa além do total** (a última
    ficou sem resposta, ou o Admin reduziu a lista): o "ao terminar". Última mensagem da IA que ficou `FALHOU` (por
    exemplo, a abertura da prospecção, R31.27): não retoma. **Bloqueios** (os do turno, sem a mensagem de
    passagem: o lead sumiu): janela de 24 h fechada no WhatsApp oficial com `templateFollowUp` → envia o template
    como `IA`, sem chamar o Claude, e ele conta como a **última** tentativa; janela fechada sem template (ou no
    Instagram e no Messenger), orçamento, limite de tokens ou de mensagens → não envia, registra `BLOQUEIO`
    "Follow-up não enviado: …" e aplica o "ao terminar" na hora; opt-out, canal desativado, SDR desligado no canal e
    IA sem chave → passa para a equipe sem mensagem, como no turno. **`TEXTO`**: envia o texto com as variáveis
    (texto vazio depois das variáveis não sai). **`IA`**: o estado do turno (bloco de sistema fora do cache) ganha
    "FOLLOW-UP n de N: o lead não responde desde <data e hora>; instrução do Admin: <instrução>. Escreva só a
    mensagem de retomada…"; o histórico mantém o que a IA disse por último e a última mensagem do usuário é a
    sintética `[o lead não respondeu à última mensagem]`; a API **ignora os critérios** devolvidos. Resposta
    **vazia**, **outra ação** que não `continuar` (o texto foi escrito para passar à equipe ou desqualificar) ou
    **vazamento** (R31.9, que aqui também confere a instrução da tentativa e a frase fixa do pedido de follow-up):
    a tentativa **não sai** — decisão `BLOQUEIO` "Follow-up n não enviado: <motivo>" com os tokens, a tentativa conta
    como usada e a próxima é agendada (ou o "ao terminar", se era a última). Falha da IA segue a R31.11 (refaz;
    esgotada, passa para a equipe **sem** a mensagem de passagem).
  - **Depois do envio:** decisão `FOLLOW_UP` ("Follow-up n de N enviado", ou "… enviado como template"), auditoria
    `sdr.follow-up` (ator `IA`) com os tokens; `mensagensIa + 1` (conta no limite da conversa, **não** em
    `mensagensSemAvanco`); `follow_up_enviados = n`; o próximo vencimento (a próxima tentativa com horário, ou, depois
    da última, o "ao terminar" sem horário); aviso `sdr.atualizado` (motivo `follow_up`). Se o lead (ou uma pessoa)
    escreveu enquanto a IA escrevia, a retomada é **descartada** como no turno (R31.2), com os tokens contados, e o
    turno comum responde. Na transação do envio a API confere de novo o que valia antes da chamada: o follow-up
    ligado, o horário (fechou → descarta e reagenda para a próxima abertura), o opt-out e a janela do canal (ou,
    no template, a marcação "não contatar por WhatsApp" e o opt-out de marketing): se mudou, descarta e a varredura
    reavalia na hora (template, "ao terminar" ou passagem sem mensagem, pela regra). "Ao terminar" aplicado: decisão `FOLLOW_UP` "Sem resposta depois de N follow-ups: <desfecho>"
    (ou a decisão do efeito: passagem ou desqualificação).
  - **Estado na conversa** (`GET /sdr/conversas/:id`): `followUp: { enviados, total, proximoEm, proximaAcao:
    'TENTATIVA' | 'AO_TERMINAR', aoTerminar }` quando há algo agendado (IA atendendo no automático, follow-up
    ligado); senão `null`. A linha do tempo mostra o tipo `FOLLOW_UP`.
  - **LGPD (R4.6):** nada novo do lead além das mensagens e decisões; anonimizar apaga a `resposta` das decisões
    `FOLLOW_UP` como as do `TURNO`.

- **R31.27** **Prospecção pela IA** (fatia G6, pedido do usuário em 02/12/2026; ajuda `docs/ajuda/sdr-prospeccao.md`).
  O SDR **inicia a conversa** pelo WhatsApp com contatos da base que não escreveram: um a um (o botão do contato
  ou do negócio) ou em lote (seleção da lista de contatos, ou um **segmento**, o mesmo dos Disparos). A IA manda
  mensagem sozinha a quem não pediu contato: nada sai em duplicidade, acima dos limites, fora do horário ou para
  quem ficou inelegível. Código: `ProspeccoesSdrService` (rotas), `EnvioDeProspeccaoSdr` (varredura e envio),
  `ElegibilidadeDaProspeccao` e as funções puras de `src/sdr/prospeccao.ts`.
  - **Quem usa.** Criar, pausar, retomar e cancelar: **Admin e líderes** (o líder, nas prospecções que vê). Ver:
    Admin e C-level todas; o líder, as da **área dele** (a área de quem criou) e as **próprias**. Membro: **403** em
    todas as rotas; C-level: 403 ao criar e nas ações. A prospecção de outra área responde **404** (não revela que
    existe). Os contatos são de todos (matriz §12): o líder prospecta qualquer contato, e o segmento só filtra pelos
    funis que ele vê (R5.9). A **elegibilidade lê negócios e conversas de todas as áreas** (contexto de sistema do
    banco, R35.2): o líder do Marketing não prospecta um cliente do Comercial mesmo sem ver o funil dele. Os
    limites gerais ficam na configuração do SDR (só o Admin): `prospeccao: { limiteDiarioPorCanal (1 a 1000,
    padrão 60), intervaloMinimoDias (0 a 365, padrão 30; 0 = sem intervalo, o contato pode ser prospectado mais de uma vez no dia) }` em `PUT /sdr/configuracao` (422 com
    `detalhes.campos`, como o follow-up; auditada antes/depois).
  - **Canais.** Só `WHATSAPP` (número `CONECTADO` e não pausado) e `WHATSAPP_OFICIAL` (sem erro registrado), com o
    **SDR em `AUTOMATICO`** no canal e a chave da IA configurada. Fora disso, **422** com o motivo
    (`detalhes.motivo = canal_nao_serve`); Instagram, Messenger, chat do site e e-mail não iniciam conversa.
    `GET /sdr/canais-de-prospeccao`: os canais que servem, com `limiteDiario`, `enviadosHoje` e `restanteHoje`
    (todas as prospecções somadas) e o `modoAbertura`; `GET /sdr/canais-de-prospeccao/:canalId/templates`: os
    templates aprovados do oficial (para quem não usa o Atendimento, como o líder do Marketing).
  - **Abertura.** **WhatsApp** (`modoAbertura = IA`): a IA **escreve** a primeira mensagem a partir do **objetivo**
    (10 a 600 caracteres), pelo mesmo pedido `turno_sdr` (persona, critérios e base em cache); o estado do turno
    (bloco de sistema fora do cache) diz "PROSPECÇÃO: o contato não escreveu; você inicia a conversa. Objetivo: …",
    com as regras (apresentar-se como assistente virtual da empresa, dizer por que está entrando em contato,
    mensagem curta, uma pergunta só, sem preço, dizer que pode pedir para não receber mais mensagens, ação
    `continuar` e critérios vazios). A última mensagem do usuário é a sintética
    `[início da prospecção: o contato ainda não escreveu]`; só o **primeiro nome** do contato vai ao modelo; numa
    conversa reaproveitada, o histórico dela vai antes. A API **ignora os critérios**; resposta **vazia**, com
    **outra ação** ou com **vazamento** (R31.9, também do objetivo e da frase fixa do pedido): nada sai, o item fica
    `FALHOU` (`motivo = resposta_da_ia`) e os tokens contam. **WhatsApp oficial** (`modoAbertura = TEMPLATE`): um
    **template aprovado** escolhido na criação (`{ nome, idioma, variaveis?: { corpo } }`, validado como o
    `templateFollowUp`: aprovado, sem mídia nem variáveis no cabeçalho e nos botões, um valor por variável do
    corpo, com as variáveis `{{contato.*}}`); sem template, ou com `modoAbertura` diferente do canal, 422; template
    no WhatsApp comum, 422. A IA assume quando o contato responder. Nos turnos seguintes, a abertura fica no
    histórico (precedida da mesma mensagem sintética) e o contexto diz que a IA iniciou a conversa.
  - **Elegibilidade** (na prévia, na criação e **de novo na hora do envio**, com o contato travado): quem não passa
    vira item `IGNORADO` com o código (`motivo`) e o texto em português: `excluido`, `sem_telefone` (nem telefone nem
    identificador do WhatsApp do canal), `opt_out` (R4.6), `nao_contatar_whatsapp` (R24.7), `cliente` (negócio ganho
    no Comercial), `negocio_aberto` (Comercial ou CS), `ia_ja_atende` (SDR `ATIVA` em outra conversa aberta),
    `conversa_com_pessoa` (conversa aberta com responsável, com o SDR em outra situação ou com fluxo do chatbot em
    andamento — em **qualquer** canal), `conversa_aguardando` (conversa aberta sem responsável em que o contato
    **espera a equipe**: `aguardandoDesde` preenchido, ou uma entrada depois da última saída — "O contato escreveu e
    está esperando resposta da equipe.") e `prospectado_recentemente` (item enviado nos últimos
    `intervaloMinimoDias`). **Ter responsável na equipe não impede a prospecção** (decisão de 02/12/2026: quase todo
    contato tem o responsável de quem o criou ou importou); o lead qualificado segue a R31.5 (rodízio). A entrada
    (R31.1) continua barrando o contato com responsável. A conversa aberta **no canal** sem responsável, sem SDR, sem
    fluxo e sem o contato esperando é **reaproveitada**; com a conversa travada, na transação do envio, a API confere
    de novo que ninguém da equipe está nela e que o contato não escreveu esperando resposta.
  - **Em lote** (`POST /sdr/prospeccoes`): nome (3 a 120), canal, objetivo, modo de abertura, template (oficial),
    público — `contatoIds` (1 a 2000, sem repetição) ou `segmento` (até 5000 contatos; acima, 422) —, `limitePorDia`
    (1 a 500, padrão 40), intervalo aleatório entre envios (`intervaloMinimoSegundos`/`intervaloMaximoSegundos`, de
    30 a 3600, padrão 120 a 300), `horarioEnvio` no formato de `horario.ts` (padrão: qualquer horário, todos os dias, 00:00–24:00, desde 07/12/2026,
    em São Paulo; inválido, 400) e `inicioEm` opcional (até 90 dias: fica `AGENDADA`). Os itens são montados na
    criação (`@@unique([prospeccaoId, contatoId])`); sem nenhum elegível, 422 com os ignorados por motivo.
    **Prévia** (`POST /sdr/prospeccoes/previa`): total, elegíveis, ignorados por motivo, amostra de 5 (os elegíveis
    primeiro; só nome e telefone mascarado) e a estimativa (`estimativaMinutos` até o fim previsto, pelo limite do
    dia, o limite do canal e o horário).
  - **Limites.** Por prospecção (`limitePorDia`) e **por canal**, somando todas as prospecções
    (`limiteDiarioPorCanal`), no dia de São Paulo; atingido, a prospecção espera a abertura do dia seguinte (com
    uma variação de até 10 minutos). O intervalo é sorteado a cada envio; a varredura roda a cada minuto (intervalo
    abaixo de 60 s volta por um job agendado). No **WhatsApp comum**, conta também o **limite diário do número**
    (R13, com o aquecimento): o que o gateway já enviou hoje (atendimento, IA e campanhas), os destinatários de
    campanha em envio e as mensagens de saída pendentes no canal, como nos Disparos; no limite, a abertura espera a
    próxima abertura do horário no dia seguinte (o gateway a adiaria para a madrugada). A abertura leva um **prazo**
    (`metadados.naoEnviarDepoisDe`: o fim da janela de envio aberta, nunca depois da meia-noite de São Paulo), que
    o adaptador passa ao gateway (`naoEnviarDepoisDe` no pedido de envio): passado o prazo — número no limite,
    pausado ou desconectado —, a mensagem fica `FALHOU` em vez de ser adiada ou segurada.
    `GET /sdr/canais-de-prospeccao` traz `restanteHoje` (o menor entre a prospecção e o número) e `restanteNoNumero`.
  - **Situações:** `AGENDADA`, `EM_ANDAMENTO`, `PAUSADA`, `CONCLUIDA`, `CANCELADA`; itens `PENDENTE`, `ENVIANDO`,
    `ENVIADO`, `IGNORADO`, `FALHOU`, `CANCELADO`. Pausar e cancelar valem **na hora** (a abertura que a IA estiver
    escrevendo não sai); cancelar marca os pendentes (e o em envio) como `CANCELADO`; retomar confere o canal de novo
    (422 se ainda não serve) e mantém o intervalo e o limite do dia; ação na situação errada, 409. Termina
    (`CONCLUIDA`) quando não sobra pendente.
  - **Envio** (varredura `sdr.prospeccao.varredura` a cada minuto: começa as agendadas, devolve a `PENDENTE` o item
    de um envio que caiu no meio, enfileira `sdr.prospeccao.enviar` das vencidas): o job **reserva** a prospecção
    (`UPDATE … RETURNING` com o vencimento: um envio por vez, o repetido não faz nada); confere canal, orçamento
    (modo IA), horário e limites; **reivindica um item `PENDENTE` de forma atômica** (`FOR UPDATE SKIP LOCKED`);
    confere a elegibilidade; no modo IA chama o Claude **fora** da transação; numa transação (prospecção e item
    travados, travas do contato e do canal) confere **de novo** a situação da prospecção, a reivindicação, o canal,
    o horário, os limites e a elegibilidade (e, no template, a marcação "não contatar" e o opt-out); só então cria ou
    reaproveita a conversa (fila padrão do canal, **sem responsável**, auditoria `conversa.criada` com
    `iniciadaPelaIa`, evento `conversa.criada`), cria o `SdrConversa` (`ATIVA`, `AUTOMATICO`, origem `prospeccao`,
    `prospeccaoId`), registra `ASSUMIU` ("A IA iniciou a prospecção") e `TURNO` (com os tokens), envia como `IA`
    pelo `enviarComoIa` (texto ou template), agenda o follow-up como em qualquer mensagem da IA (R31.26), marca o
    item `ENVIADO` (com a conversa e a mensagem) e audita `sdr.prospeccao.enviada` (ator `IA`). Se algo mudou, nada
    sai: o item volta a `PENDENTE` (horário, limite, prospecção pausada) ou fica `IGNORADO` (elegibilidade), e os
    tokens contam numa decisão sem conversa (sem o texto, LGPD).
  - **Falhas.** Falha passageira da IA: o item volta para depois (5 min × tentativa); na **3ª**, `FALHOU`
    (`falha_da_ia`). Erro que se repetiria, `FALHOU` na hora. Chave recusada, **orçamento esgotado**, canal
    desconectado, desativado ou fora do automático, template que deixou de estar aprovado: **pausa** a prospecção
    com o motivo (`pausaMotivo`) e avisa quem criou (notificação `sdr.prospeccao_pausada`, auditoria
    `sdr.prospeccao.pausada` com `automatica: true`). Uma falha no item não para a prospecção. **A abertura que
    falha no canal** (número sem WhatsApp, prazo vencido no gateway, falha definitiva; pelo gancho
    `aoFalharSaida` do Atendimento, na transação que marca a mensagem `FALHOU`): o item vira `FALHOU` (`envio`,
    com o erro), o SDR fica `ENCERRADA` com o agendamento do follow-up zerado (decisão `BLOQUEIO`) e a conversa que
    a prospecção abriu (sem mensagem antes da abertura) é resolvida pelo sistema, **sem pesquisa**; a conversa
    reaproveitada fica aberta. O follow-up (R31.26) também não retoma quando a última mensagem da IA ficou `FALHOU`.
  - **Individual** (`POST /sdr/prospeccoes/contato`, `{ contatoId, canalId, objetivo, template?, horarioEnvio? }`):
    uma prospecção de 1 contato com o nome "<contato> — <data>". Contato que não pode ser prospectado: **422** com o
    texto do motivo (`detalhes.motivo`), nada é criado. Envia **na hora** se o horário e o limite do canal deixam (sem
    o intervalo entre envios, mas conta no limite por canal e no do número); senão, responde quando vai sair.
    Resposta (201): `{ prospeccao, item, enviada, previstoPara, motivoDaEspera, aviso, jaExistia }`. **Clique
    repetido** (idempotente): se o contato já tem item `PENDENTE` ou `ENVIANDO` neste canal numa prospecção que
    ainda corre, a resposta é esse item, com **200** e `jaExistia: true`, sem criar outra (dois cliques ao mesmo
    tempo: uma trava por contato e canal; o segundo recebe o do primeiro). Se a prospecção dele é de outra área, 409.
  - **Depois do envio** o SDR segue normal: a resposta do contato vira turno na mesma conversa (R31.2–R31.7,
    R31.26), e o `sdr.lead_qualificado` leva `origem: 'prospeccao'` e o `prospeccaoId` (o evento também leva a
    origem nas outras entradas). "Respondeu" = há mensagem de entrada na conversa depois do envio (calculado na
    leitura). A abertura não grava a "primeira resposta da IA" (o contato não esperava nada).
  - **Pedido para não receber mais** (R4.6). Na conversa de origem `prospeccao`, quando a mensagem do contato é
    uma palavra de saída dos Disparos (sozinha, sem acento nem caixa) ou uma frase como "não quero receber", "pare
    de mandar", "não me mandem mais", "me tira da lista", "descadastrar": o **opt-out** é aplicado na hora, **sem
    chamar a IA** (auditoria `contato.atualizado` com `regra: 'R4.6'` e `origem: 'prospeccao'`, evento
    `contato.atualizado`), a IA se despede ("Tudo bem! Você não vai mais receber mensagens nossas por aqui…") e
    passa a conversa para a equipe (categoria `opt_out`): a IA para. Se a IA mesma passa a conversa com a
    categoria de opt-out ("pediu para parar", como manda o prompt), o opt-out também é aplicado; a resposta dela já
    foi a despedida. A categoria `opt_out` do BI passa a reconhecer "pediu para parar" e "não quer mais receber".
  - **Lista e detalhe.** `GET /sdr/prospeccoes` (`status` com vírgulas, `canalId`, paginada) com o resumo e as
    contagens (`total`, `pendentes`, `enviados`, `ignorados`, `falharam`, `cancelados`, `responderam`,
    `qualificados`) e as ações permitidas **para quem consulta** (`acoes`: o C-level recebe tudo `false`);
    `GET /sdr/prospeccoes/:id` com os campos da prospecção, os ignorados por motivo e os itens paginados (contato com
    o telefone mascarado, situação, motivo, enviado em, próxima tentativa, respondeu, situação, nota e temperatura do
    SDR, conversa). `POST /sdr/prospeccoes/:id/pausar|retomar|cancelar`.
  - **Auditoria:** `sdr.prospeccao.criada`, `.pausada`, `.retomada` e `.cancelada` (ator: quem agiu; a pausa
    automática, o sistema) e `sdr.prospeccao.enviada` por item (ator `IA`).
  - **LGPD (R4.6):** a prévia e as listas mostram só o nome e o telefone mascarado; a exportação do titular traz as
    prospecções em que o contato entrou (`sdr.prospeccoes`); anonimizar apaga a resposta das decisões como já é feito.

- **R31.28** **Pacote do SDR** (fatia G9, pedido do usuário em 04/12/2026; ajuda `docs/ajuda/configuracoes-sdr-ia.md`,
  seção "Importar pacote"). O Admin aplica pela tela, de uma vez, um arquivo JSON (até 1 MB) com a configuração,
  os artigos e os critérios do SDR: `{ configuracao, artigos[{titulo, conteudo}], criterios[{chave, rotulo, instrucao,
  tipo, opcoes, alvo, campo, peso, obrigatorio, ordem}], criteriosDoModeloParaInativar[chave], artigosParaInativar[titulo] }`
  (tudo opcional; `versao` é só anotação). Código: `PacoteSdrService` (rotas) e `src/sdr/pacote-sdr.ts` (leitura e resumo).
  - **Rotas (só Admin, como `PUT /sdr/configuracao`; os outros papéis recebem 403).** `POST /sdr/pacote/previa` confere
    tudo e devolve o resumo **sem gravar**; `POST /sdr/pacote/aplicar` grava e devolve o mesmo resumo. Resumo:
    `configuracao.alteracoes[{campo, antes, depois}]` (textos longos cortados em 80 caracteres), `artigos` e
    `criterios` com `novos[]`, `atualizados[]`, `inativados[]` e `mantidos` (quantos já existentes não mudaram) e `avisos[]`.
  - **Validação única.** A estrutura segue os DTOs de `/sdr/configuracao`, `/sdr/artigos` e `/sdr/criterios`; o conteúdo
    (follow-up, destino do critério, opções, limites de 100 artigos e 30 critérios, faixas) passa pelas **mesmas operações**
    do serviço de configuração (a prévia executa tudo e desfaz a transação). Erro de pacote é **400** dizendo onde está
    (`criterios[3].peso: …`, `configuracao.followUp.…`); título repetido, chave repetida e item que está ao mesmo tempo na
    lista e na lista a inativar também são 400. Campos que o pacote não conhece são **ignorados** e viram avisos.
  - **Aplicar é tudo ou nada**, numa transação. Configuração: grava os campos enviados (o `followUp` inteiro inclusive).
    Artigos: casa pelo **título** (sem diferença de maiúsculas nem de espaços nas pontas); o existente tem o conteúdo
    atualizado e é **reativado** (cada mudança gera versão, como na edição normal); o novo nasce ativo; os de
    `artigosParaInativar` ficam **inativos** (rascunho); os demais não mudam. Critérios: casa pela **chave**; o existente
    é atualizado por inteiro e ativado; o novo é criado; os de `criteriosDoModeloParaInativar` ficam inativos; a ordem
    final é a do pacote (empate pela posição na lista), com os demais critérios depois, na ordem em que estavam. Nome
    não encontrado em uma lista de inativar vira aviso.
  - **Idempotente:** aplicar o mesmo pacote de novo não cria nem muda nada (2ª vez: tudo vazio no resumo).
  - **Auditoria:** um registro `sdr.pacote-aplicado` ("SDR: pacote aplicado …") com o resumo, sem os textos longos
    (mais os registros normais de cada artigo e critério alterado).
  - Limite do texto "tom" da persona passou de 400 para **600** caracteres (o pacote da Bee tem 450).

### Matriz de acesso — SDR com IA

| Recurso | Admin | C-level | Líder | Membro | Marketing |
| --- | --- | --- | --- | --- | --- |
| Configurar (geral, canais, base, critérios, orçamento, follow-up e template do follow-up), simulador, uso e registro de decisões (R31.15–R31.21, R31.26) | ✓ | — | — | — | — |
| Importar pacote (prévia e aplicar, R31.28) | ✓ | — (403) | — (403) | — (403) | — (403) |
| Estado do SDR na conversa, linha do tempo, "Assumir" e "Devolver para a IA" (R31.7) | todas | todas | as que vê (R12) | as que vê | — (403) |
| Aprovar ou descartar a sugestão (R31.3) | todas | todas | as que vê | as que vê | — |
| Cartão de qualificação do contato e do negócio (R31.14) | ✓ | ✓ | como as telas | como as telas | como as telas |
| Aviso de orçamento e de falha da IA (R31.8, R31.11) | ✓ | — | — | — | — |
| Aviso de lead qualificado e de passagem para humano | — | — | o vendedor ou responsável | o vendedor ou responsável | — |
| Painel SDR do BI (R31.24) | ✓ (com custo em tokens) | ✓ (com custo em tokens) | o que vê nas conversas, sem custo | o que vê nas conversas, sem custo | — (403) |
| Webhook de saída `sdr.*` e gatilho de automação (R31.22, R31.23) | webhooks: só Admin | — | automação conforme R19 | — | — |
| Filtro "atendidas pela IA" na lista de conversas (R31.25) | todas | todas | as que vê | as que vê | — (403) |
| Prospecção pela IA: criar (lote e individual), prévia, pausar, retomar e cancelar (R31.27) | ✓ | — (403) | ✓ (as que vê) | — (403) | líder: como o líder; membro: 403 |
| Prospecção pela IA: ver lista, detalhe e canais de prospecção (R31.27) | todas | todas | as da área e as próprias | — (403) | líder: como o líder; membro: 403 |
| Limites gerais da prospecção (`prospeccao` em `/sdr/configuracao`, R31.27) | ✓ | — | — | — | — |

Regras da matriz (testadas por papel no cenário 307): as rotas de **configuração** (`/sdr/configuracao`,
`canais`, `artigos`, `criterios`, `campos-disponiveis`, `uso`, `decisoes`, `simulador`) respondem **403** a
todo papel que não seja Admin. As rotas da **conversa** (`GET /sdr/conversas/:id`, `POST …/assumir`,
`POST …/devolver`) e das **sugestões** (`aprovar`, `descartar`) seguem a visibilidade da conversa (R12): quem a vê
pode; quem não a vê recebe **404** (a conversa de outra área não revela que existe) e o Marketing recebe
**403** (não usa o Atendimento); sem sessão, 401. O cartão de qualificação do contato e do negócio segue a
visibilidade das telas de contato e de negócio. **Assumir** e **aprovar** têm o mesmo alcance de responder
a conversa.

### Cenários de aceitação (Onda G, SDR com IA)

Continuam a numeração da Onda E (até o 273); cada um tem teste automatizado ("cenário N" no nome, em
`test/sdr.e2e-spec.ts`; os de 303 a 307, em `test/sdr-integracoes.e2e-spec.ts`) contra um Postgres real e a Anthropic falsa dos testes (`test/sdr-apoio.ts`); o
esquema, a qualificação (tipos, nota, temperatura, ação conferida) e o prompt têm testes de unidade em
`src/sdr/*.spec.ts`.

274. A IA assume lead novo no automático: conversa sem responsável, estado ativo, resposta pelo adaptador como
     `IA` e selo no resumo da conversa (R31.1, R31.3).
275. Não assume cliente com negócio no Comercial, contato com responsável, contato com opt-out nem canal
     desligado; esses seguem o fluxo normal (R31.1).
276. Agrupa mensagens seguidas do lead num só turno; as outras mensagens não repetem o turno (R31.2).
277. No máximo uma execução por conversa por vez; a trava vencida libera (R31.2).
278. Sugestão: conversa distribuída, nada enviado, aprovar com texto editado envia como a pessoa, descartar não
     envia e uma sugestão resolvida não se resolve de novo (R31.3).
279. Critérios gravados com origem IA e confiança, no campo do contato; nota, temperatura, decisão com tokens,
     modelo e versão da base; auditoria como `IA`; estado e linha do tempo na conversa (R31.4, R31.21).
280. Qualificado: negócio no Comercial pela passagem e pelo rodízio (o segundo lead vai para o outro vendedor),
     nota com resumo e qualificação, campos do negócio, conversa atribuída, aviso ao vendedor, evento e decisão (R31.5).
281. Pedido de humano: conversa distribuída, nota interna com o resumo, aviso ao responsável, a IA para e
     "Devolver" a retoma (R31.6, R31.7).
282. Humano que envia mensagem ou clica em "Assumir" para a IA; quem não vê a conversa recebe 403 (R31.7).
283. Uma pessoa responde enquanto a IA pensa: a resposta da IA é descartada e os tokens contam (R31.7).
284. Orçamento mensal: aviso a 80% e a 100% (uma vez), corte com passagem para a equipe e mensagem de passagem,
     uso do mês e simulador bloqueado (R31.8).
285. Limites por conversa: mensagens da IA, mensagens sem avanço e tokens (R31.6, R31.8).
286. Injeção: lead e base como dados delimitados, prompt de sistema intacto, resposta que vaza é trocada, nenhum
     dado de outro contato no pedido (R31.9).
287. Janela de 24 h fechada e opt-out: a IA não contata e passa para a equipe; na sugestão a janela não impede
     (R31.10).
288. Falhas: refaz e responde uma vez; chave recusada e recusa por política passam para a equipe e a chave avisa o
     Admin (R31.11).
289. Desqualificado: sem negócio, com o motivo, e dá para devolver (R31.12).
290. Convive com o chatbot: a IA espera o fluxo e assume quando o fluxo a chama (R31.13).
291. Cartão de qualificação do contato e do negócio, com origem, confiança e `null` sem atendimento da IA (R31.14).
292. Só o Admin configura (403 para os demais); a primeira leitura traz o modelo de captação de alunos (R31.15).
293. Configuração geral com validação e auditoria; a persona e o modelo novos entram no prompt (R31.15).
294. Modo por canal: só canais de conversa (e-mail é 422), auditado (R31.16).
295. Base de conhecimento versionada: criar, alterar, restaurar, excluir; só os ativos vão no prompt; a versão da
     base vai na decisão (R31.17).
296. Critérios: validações, ordem, exclusão, modelo de captação reaplicado e campos disponíveis (R31.18).
297. Critério de campo personalizado existente grava no contato com o tipo certo; valor fora do tipo é recusado
     (R31.19).
298. Simulador: usa a configuração atual, não grava nada no CRM, devolve critérios/nota/ação e conta tokens (R31.20).
299. Simulador valida a entrada, mostra por que a ação foi trocada e trata a falha da IA (R31.20).
300. O Admin lê o registro de decisões com filtros (R31.21).
301. Tempo real: `sdr.atualizado` chega às salas da conversa a cada turno e a cada mudança de situação (R31.21).
302. LGPD: anonimizar o contato apaga os valores descobertos, as sugestões e os textos das decisões; o registro
     de tokens fica (R31.9, R4.6).
303. Webhook de saída: `sdr.lead_qualificado` e `sdr.lead_desqualificado` aparecem entre os eventos
     assináveis e chegam com contato, negócio, vendedor, canal, nota, temperatura, critérios, motivo e resumo,
     sem o histórico da conversa (R31.22).
304. Gatilho "Lead qualificado pela IA": entidade negócio, filtro de temperatura e de canal casam ou não,
     temperatura inválida é recusada (R31.23).
305. BI do SDR: atendidas, qualificadas, desqualificadas, passadas por motivo, primeira resposta, conversão
     para o Comercial (negócio ganho) e tokens, por canal e por dia; filtro de canal; Marketing recebe 403;
     membro não vê o custo em tokens (R31.24).
306. Lista de conversas filtra por `atendidasPelaIa`, `sdrModo` e `sdrSituacao`, com valor inválido recusado (R31.25).
307. Matriz de acesso por papel nas rotas do SDR: configuração só do Admin; conversa, Assumir e Devolver para quem a vê
     (404 para outra área, 403 para o Marketing), 401 sem sessão (R31.15, R31.22).
308. O fluxo do chatbot não passa para a IA contato com negócio no CS, com opt-out, conversa já desqualificada
     ou com responsável humano (R31.1, R31.13).
309. Dois jobs da mesma conversa: o que pega a trava depois do outro terminar não responde de novo (R31.2).
310. Assumir e Devolver durante um turno: o turno antigo é descartado (tokens contados) e só o novo responde (R31.2, R31.7).
311. Erro ao aplicar o turno: tokens registrados, conversa passa para a equipe, Admin avisado, sem nova chamada (R31.11).
312. Erro 400 da API e `max_tokens` passam para a equipe na hora, sem refazer o job (R31.11).
313. Janela fechada com orçamento esgotado: a mensagem de passagem não é enviada (R31.10).
314. Transações simultâneas acima dos 80% notificam o Admin uma vez só (R31.8).
315. LGPD: a exportação traz o que o SDR guarda; o motivo da IA não fica no título nem na auditoria (R31.9, R4.6).

### Cenários de aceitação (G4, follow-up do SDR)

Continuam a numeração (até o 416); cada um tem teste automatizado ("cenário N" no nome) em
`test/sdr-follow-up.e2e-spec.ts`; a validação, o cálculo do próximo envio e o pedido ao modelo têm testes de unidade
em `src/sdr/follow-up.spec.ts`.

417. A resposta da IA agenda o follow-up (estado `followUp` na conversa); desligado ou no modo sugestão, nada é
     agendado e a varredura não pega (R31.26).
418. Só o Admin configura o follow-up; validação 422 por campo (espera, modo, instrução, variável desconhecida,
     tentativas, horário, ação) e auditoria antes/depois (R31.26, R31.15).
419. A sequência inteira: tentativa pela IA (pedido com "FOLLOW-UP", mensagem sintética e critérios ignorados), texto fixo com variáveis e sem tokens, decisões e auditoria `sdr.follow-up` como `IA`, e
     o "ao terminar" `MANTER`; o lead volta e a sequência recomeça (R31.26).
420. Horário próprio e do canal: fora dele a tentativa espera a próxima abertura (com a variação de até 10 minutos);
     canal sem horário = qualquer hora (R31.26).
421. O lead responde depois da reivindicação: a tentativa não sai e a sequência recomeça depois da resposta da IA
     (R31.26).
422. Assumir, Devolver e uma pessoa que escreve zeram o agendamento; "Devolver" não dispara follow-up vencido (R31.26,
     R31.7).
423. "Ao terminar" `ENCERRAR`: conversa resolvida como sistema, sem pesquisa, com o aviso, o evento e a auditoria de
     ator `IA`; o lead volta e a IA atende a conversa nova (R31.26, R31.1).
424. "Ao terminar" `PASSAR_EQUIPE` (sem mensagem, categoria `sem_resposta`) e `DESQUALIFICAR` (com o evento) (R31.26).
425. Janela de 24 h fechada: no WhatsApp oficial vai o template configurado (validado ao salvar: inexistente, não
     aprovado, com mídia, variáveis, outro tipo de canal) e conta como a última; sem template não envia e aplica o
     "ao terminar" (R31.26, R31.10).
426. Opt-out passa para a equipe sem mensagem; orçamento esgotado não envia e aplica o "ao terminar" (R31.26, R31.8).
427. O lead escreve enquanto a IA escreve o follow-up: a retomada é descartada com os tokens contados e a IA responde
     ao lead (R31.26, R31.2).
428. A varredura não duplica: duas ao mesmo tempo reivindicam uma vez; o job repetido e o job de outra tentativa não
     enviam (R31.26).
429. Simulador do follow-up pela IA e por texto fixo, com a configuração da tela, tentativa além do total (422) e só
     o Admin (R31.26, R31.20).
430. BI: follow-ups enviados, leads que responderam e "Sem resposta ao follow-up" nas passagens; anonimizar apaga o
     texto dos follow-ups (R31.26, R31.24, R4.6).
431. Um job de follow-up reivindicado antes de "Devolver" não envia (a situação mudou); nem um agendamento que sobrou
     depois de uma pessoa escrever ao lead (R31.26).
432. Falha passageira da IA no follow-up enquanto o lead escreve: o job deixa o turno comum na fila, a IA responde ao
     lead e o job refeito não envia (R31.26, R31.11).
433. A IA pede outra ação ou repete a instrução da tentativa (ou a frase fixa do pedido, também no simulador): a
     tentativa não sai, conta como usada e a próxima segue o calendário (R31.26, R31.9).
434. Na fila `sdr.turno`, o turno do lead tem prioridade maior e roda antes do follow-up que venceu antes (R31.26).
435. Mudar as esperas vale para o que já está marcado: ao salvar, a varredura recalcula e só reagenda o que não
     venceu; o que já passou sai (R31.26).
436. Enquanto a IA escreve: follow-up desligado ou janela fechada descartam a retomada (tokens contados) e a regra
     reavalia na hora; o template não sai para contato marcado "não contatar por WhatsApp" (R31.26, R4.6).

### Cenários de aceitação (G6, prospecção pela IA)

Continuam a numeração (até o 436); cada um tem teste automatizado ("cenário N" no nome) em
`test/sdr-prospeccao.e2e-spec.ts`; a elegibilidade, o ritmo, o horário, os limites e o pedido ao modelo têm testes de
unidade em `src/sdr/prospeccao.spec.ts`.

437. Só Admin e líderes criam e conduzem; C-level vê tudo e não cria; o líder vê as da área e as próprias (a de outra
     área é 404); membro 403 em tudo; a criação é auditada com a pessoa (R31.27).
438. Só WhatsApp com o SDR automático e conectado serve (422 com o motivo no modo sugestão, desconectado, chat do
     site; template no WhatsApp comum); a lista de canais traz o que sobra hoje; a configuração geral é do Admin e
     validada (R31.27).
439. Prévia com elegíveis (o contato com responsável entra), ignorados por motivo, amostra com o telefone mascarado e estimativa; o líder do Marketing
     não prospecta cliente do Comercial; público por segmento dentro do que o líder vê (R31.27, R5.9).
440. Envio pela IA: conversa sem responsável, SDR ativo de origem prospecção, `ASSUMIU` e `TURNO` com tokens, pedido
     com "PROSPECÇÃO", o objetivo, só o primeiro nome e a mensagem sintética; auditoria `enviada` como `IA`; um de
     cada vez no intervalo; termina sozinha (R31.27).
441. WhatsApp oficial: a primeira mensagem é o template aprovado (sem chamar o Claude); template ausente, pendente ou
     modo de abertura errado é 422; a marcação "não contatar por WhatsApp" fica de fora (R31.27).
442. Limite por dia da prospecção e por canal (todas somadas): o resto espera o dia seguinte; a individual respeita
     o limite do canal e diz quando sai (R31.27).
443. Fora do horário de envio nada sai e a prospecção espera a próxima abertura; horário inválido é 400 (R31.27).
444. Pausar, retomar e cancelar valem na hora, com auditoria e 409 na situação errada; pausar enquanto a IA escreve
     não deixa a abertura sair (R31.27).
445. Quem ficou inelegível entre a criação e o envio (opt-out) ou enquanto a IA escrevia (negócio no CS) não recebe
     nada; os tokens contam sem o texto; contato que a IA já atende fica de fora de outra prospecção (R31.27).
446. O contato responde: turno do SDR na mesma conversa, com a abertura no histórico, e qualificação com
     `origem: 'prospeccao'` no evento; a exportação do titular traz a prospecção (R31.27, R31.5, R4.6).
447. Com o follow-up ligado, a abertura agenda a 1ª tentativa (R31.27, R31.26).
448. Sem duplicidade: dois jobs da mesma prospecção enviam uma vez; duas prospecções com o mesmo contato, ao mesmo
     tempo, mandam uma mensagem só (R31.27).
449. Falha passageira da IA tenta de novo e, na 3ª, `FALHOU`; outra ação falha o item; chave recusada pausa e avisa
     quem criou (R31.27, R31.11).
450. Individual: envia na hora; contato que não pode ser prospectado é 422 com o motivo; fora do horário diz quando
     sai (R31.27).
451. BI do SDR: prospectados, responderam, qualificados e a tabela por prospecção; a lista traz as mesmas contagens
     e filtra por situação (R31.27, R31.24).
452. Ter responsável não impede a prospecção (o qualificado segue a R31.5); quem espera resposta da equipe fica de
     fora (`conversa_aguardando`), também se escrever na conversa enquanto a IA escreve (R31.27).
453. Número do WhatsApp no limite do dia: a abertura espera o dia seguinte; a que sai leva o prazo da janela, que o
     adaptador passa ao gateway; no gateway, prazo vencido ou limite com prazo hoje é `FALHOU`, não madrugada
     (R31.27, R13; o lado do gateway em `test/whatsapp-gateway.e2e-spec.ts`).
454. A abertura que falha no canal: item `FALHOU`, SDR encerrado sem follow-up, conversa resolvida sem pesquisa; o
     follow-up não retoma mensagem da IA que não saiu (R31.27, R31.26).
455. O contato pede para não receber mais (frase, sem chamar a IA; ou a passagem "pediu para parar" da IA): opt-out
     auditado, despedida e a IA para (R31.27, R4.6).
456. BI: a prospecção fica fora da primeira resposta da IA (a abertura não a grava) e os tokens das aberturas
     descartadas contam no cartão sem filtro (R31.27, R31.24).
457. As ações da prospecção seguem o papel de quem consulta: o C-level recebe tudo `false` (R31.27).
458. Individual com clique repetido (em sequência e ao mesmo tempo): 200 com o item que já existe, sem criar outra
     prospecção nem mandar duas mensagens (R31.27).

### Cenários de aceitação (G9, pacote do SDR)

Continuam a numeração (até o 474); cada um tem teste automatizado ("cenário N" no nome) em
`test/sdr-pacote.e2e-spec.ts` (pacotes reais em `test/fixtures/pacote-sdr-*.json`); a leitura, o resumo e os erros por
caminho têm testes de unidade em `src/sdr/pacote-sdr.spec.ts`.

475. A prévia valida e resume (configuração, artigos e critérios novos, atualizados e inativados, avisos) sem gravar nem auditar (R31.28).
476. Aplicar cria, atualiza e inativa: versão nova do artigo, artigo reativado, ordem dos critérios do pacote, auditoria sem texto longo (R31.28).
477. Aplicar duas vezes: a segunda não cria nem altera nada (R31.28).
478. Pacote inválido é 400 com o caminho do erro (`criterios[1].peso`) e nada muda (R31.28).
479. Erro no meio da aplicação (follow-up inválido; critério com destino inválido) desfaz tudo (R31.28).
480. Só o Admin usa as duas rotas; os outros papéis recebem 403 e nada muda (R31.28).
481. Os pacotes reais da Bee e da BRL passam pela prévia e aplicam sem erro, e a segunda aplicação não traz nada novo (R31.28).

---

## 44. Integrações: aplicativos (R32)

> Onda H, fatia H1 (2026-11-04). A tela "Integrações — Webhooks e aplicativos" do Clint: um catálogo de
> aplicativos, uma integração por aplicativo com ação (alvo × modo), mapeamento, histórico e saída. A R32
> **estende** a R8 (entrada) e a R9 (saída): não há um segundo caminho de processamento. O Facebook Lead Ads
> e as plataformas de curso (Hotmart, Kiwify, Eduzz) chegaram na fatia H2 (R32.11, R32.14 e R32.15).
> Referência dos formatos: `trabalho/referencias/clint-integracoes.md`.

- **R32.1 Aplicativos e catálogo.** Cada integração de entrada (`webhooks_entrada`) tem um **aplicativo**:
  `WEBHOOK`, `ELEMENTOR`, `RD_STATION`, `ACTIVE_CAMPAIGN`, `GREAT_PAGES`, `LEAD_LOVERS`, `MANYCHAT`, `TYPEFORM` e,
  na H2, `FACEBOOK_LEAD_ADS`, `HOTMART`, `KIWIFY`, `EDUZZ` (criar integração desses últimos dá 422). O aplicativo não
  muda depois de criado. O catálogo (`GET /webhooks/aplicativos`, só Admin) vem em ordem alfabética e diz, por
  aplicativo, o que ele pede: credencial (campos, com os segredos marcados), segredo de autenticidade, tipos de
  conteúdo, o passo a passo do lado da ferramenta, o modelo de mapeamento pronto, se busca campos e se escolhe
  formulário. Cada aplicativo é um **adaptador** (`src/webhooks/aplicativos/<app>.ts`) com: converter o corpo
  em itens, verificar a autenticidade, o modelo, o passo a passo e, quando há credencial, testá-la e buscar
  campos. As integrações vão a `/webhooks/entradas` (o mesmo recurso de sempre) e várias podem existir por
  aplicativo e por funil. Os pontos de entrada que já existiam viraram o aplicativo `WEBHOOK`, alvo `NEGOCIO`,
  modo `CRIAR_OU_ATUALIZAR`, com o **mesmo endereço e o mesmo comportamento** (R8.5, R5.6). O endereço público
  continua `POST /webhooks/entrada/{token}` e aceita query string (a Kiwify assina por ela, H2).
  **Endereço reaberto.** Para o assistente reabrir o passo "Endereço" e para o CRM registrar o webhook no
  Typeform, as integrações criadas a partir da Onda H guardam também o token **cifrado** (AES-256-GCM, R10.3; o
  hash da R8.2 continua sendo o que autentica). `GET /webhooks/entradas/{id}/endereco` devolve a URL completa
  (só Admin); nos pontos antigos (sem o token cifrado) é 422 e a saída é regenerar o token.
- **R32.2 Modelos, corpo e segredo.** `modeloMapeamento`: o Webhook usa `GENERICO`, `DISPAROS_BRL` (R8.1) ou
  `PERSONALIZADO`; os demais aplicativos usam `DO_APLICATIVO` (o modelo pronto do adaptador, padrão) ou
  `PERSONALIZADO`. O **formulário `application/x-www-form-urlencoded`** é lido pelo CRM com chaves aninhadas
  (`fields[email][value]`, `form[name]`, `contact[fields][3]`, `tags[]`): índices numéricos viram chaves do
  objeto, não posições de lista (o id 3 do ActiveCampaign não se perde); só `a[0]`, `a[1]`… consecutivos, `a[]` e
  chaves repetidas viram lista. Os caminhos do mapeamento aceitam `contact.fields.3` e `contact[fields][3]`.
  Por aplicativo, o adaptador entrega ao mapeamento: **Elementor**, o campo `<id>` com o valor (de
  `fields[<id>][value]` com "Advanced Data", ou das chaves simples), `form_id`, `form_name` e `meta_page_url`; as
  UTMs vêm de campos ocultos `utm_*`. **RD Station**, um item por lead de `{"leads":[…]}` (ou o lead único) com
  `entity_type`; nome, e-mail, `mobile_phone`/`personal_phone`, empresa, cargo, etiquetas, `custom_fields.*` e
  `cf_*` (campos personalizados) e UTMs de `last_conversion`/`first_conversion`. **ActiveCampaign**, `contact[…]` e
  `deal[…]`, com `contact.full_name` (nome + sobrenome). **Great Pages** e **Lead Lovers**, as chaves digitadas pelo
  usuário. **ManyChat**, o Full Contact Data (inclusive dentro de `data`), `custom_fields` como objeto ou lista
  `{name,value}` e `tags` como lista de nomes. **Typeform**, uma chave por pergunta (o `ref`), `hidden.*`,
  `variables.*`, `form_id`, `form_title`, os apelidos `nome`, `email` e `telefone` (a primeira pergunta do tipo) e o
  `event_id`. O **segredo** (`segredoCifrado`) segue o aplicativo: o Webhook usa o HMAC `X-Assinatura` (R8.3) opcional;
  o RD Station, uma **chave opcional num cabeçalho** (`X-RD-Chave`, ou o nome em `configuracao.cabecalhoDeAutenticacao`),
  comparada em tempo constante e **não guardada** no histórico; o Typeform, um segredo **gerado pelo CRM** (R32.9); os
  demais não usam segredo (o endereço secreto é a proteção; pedir segredo dá 400/422).
- **R32.3 Ação: alvo × modo.** A integração escolhe o **alvo** (`NEGOCIO` ou `CONTATO`) e o **modo**: `CRIAR`
  (todo recebimento cria um negócio novo, mesmo que o contato já tenha um aberto no funil; é a única exceção da R5.6),
  `CRIAR_OU_ATUALIZAR` (se o contato tem negócio aberto no funil da integração, atualiza o **mais recente** e registra a
  reconversão, R5.6; senão, cria) e `ATUALIZAR` (só atualiza: sem contato ou sem negócio aberto no funil, o
  recebimento fica `IGNORADO`, com o motivo, e nada é criado). No alvo `CONTATO` o contato é achado por e-mail ou
  telefone (R4.2): `CRIAR` deduplica e cria; `CRIAR_OU_ATUALIZAR` cria ou **sobrescreve** nome, cargo, etiquetas (somam) e
  campos personalizados (mesclam) de quem já existe; `ATUALIZAR` só acha e sobrescreve. No alvo `NEGOCIO`, o contato
  existente só ganha o que faltava (reconversão, R4.2), como sempre. Todos exigem e-mail ou telefone; só o modo
  `ATUALIZAR` dispensa o nome (no mapeamento personalizado e na prévia). A ação padrão é `NEGOCIO` + `CRIAR_OU_ATUALIZAR`.
- **R32.4 Atualizações pelo recebimento.** O mapeamento ganha os destinos `etapa`, `dono`, `status`, `motivoPerda` e
  `negocio.camposPersonalizados.<chave>` (além de título, valor, valor recorrente, contato, UTMs, etiquetas e
  `camposPersonalizados.<chave>`). **Etapa**: o nome (sem diferenciar maiúsculas e acentos) ou a posição de 1 a n no
  funil; o nome vale antes da posição. **Dono**: o e-mail ou o **identificador nas integrações** de um usuário ativo da
  área do funil (ou C-level/Admin); no negócio novo o dono mapeado vira o responsável (em vez do rodízio) e no existente
  troca o responsável e o notifica. **Status**: `aberto`, `ganho` ou `perdido` (também `open`, `won`, `lost`); a perda
  segue a **R5.5**: usa o motivo mapeado (`motivoPerda`); senão, o **motivo padrão** da integração; sem nenhum dos dois,
  o negócio não é perdido (aviso). Etapa e status juntos: a etapa vence, com aviso. Mover roda as passagens (R5.7).
  **Status inicial** do negócio criado: `ABERTO` (padrão), `GANHO` (vai à etapa de ganho) ou `PERDIDO` (vai à etapa de
  perda com o motivo padrão, obrigatório com este status). **Identificador nas integrações**: campo opcional do usuário
  (`identificadorIntegracao`, até 100 caracteres: letras, números e `. _ - @ + :`), **único sem diferenciar maiúsculas**
  (409), editado pelo Admin em `POST/PATCH /usuarios`.
- **R32.5 Avisos.** Valor desconhecido não derruba o recebimento: o resto é aplicado, o recebimento fica `PROCESSADO` e
  cada valor descartado vira um **aviso** (`avisos` do recebimento e no fim da mensagem): `Etapa "X" não existe no funil
Y: ignorada.`, `Dono "x" não encontrado…`, `Status "talvez" desconhecido…`, valores monetários, e-mail ou telefone
  inválidos. Erros de dados (sem nome, sem e-mail nem telefone, configuração) continuam `ERRO`. Contato do ManyChat sem
  e-mail e telefone (como o do Instagram) dá a mensagem "colete e-mail ou telefone no fluxo".
- **R32.6 Itens por recebimento.** Um recebimento pode ter vários itens (cada lead do RD Station). Cada item roda em
  transação própria e o resultado fica em `resultados` (`itens` na API: índice, rótulo `lead 2 de 3`, status, mensagem,
  contato, negócio, avisos). O status do recebimento: `ERRO` se algum item falhou, `PROCESSADO` se algum foi
  processado, `IGNORADO` se todos foram ignorados; a mensagem conta e explica. **Limite de 100 itens por recebimento**: os
  leads além dos 100 primeiros não são processados e viram um único resultado `IGNORADO` (rótulo `excedentes`) com o
  aviso. **Reprocessar** refaz só os itens não
  processados (os processados não se repetem nem somam reconversão).
- **R32.7 Campos recebidos e histórico.** `GET /webhooks/entradas/{id}/campos-recebidos` lista os caminhos de campo
  dos últimos recebimentos aceitos (padrão 20; o corpo passa pelo adaptador), com tipo, ocorrências e um **valor de
  exemplo mascarado** (`ma•••@empresa.com.br`, `•••••••4321`, `Mar•••`; segredos por nome do campo viram `••••`); os
  recusados na chegada não entram. O **histórico** de todas as integrações (`GET /webhooks/recebimentos`) filtra por data
  (`de`, `ate`), `status`, `aplicativo` e `integracaoId` (vários valores por vírgula), traz o aplicativo, a integração, os
  avisos e os itens, e tem detalhe (`/{id}`, com cabeçalhos e corpo, para copiar o JSON) e `POST /{id}/reprocessar`.
  Retenção de 90 dias (R8.6). As rotas por integração (`/webhooks/entradas/{id}/recebimentos`) continuam.
- **R32.8 Credencial e busca de campos.** Os aplicativos com credencial pedem os campos que o catálogo informa:
  ActiveCampaign (`urlConta`, `chaveApi`), ManyChat (`chaveApi`) e Typeform (`token`, o Personal Token). A credencial é
  **guardada cifrada (R10.3) e devolvida só mascarada** (os campos não secretos aparecem; os secretos mostram só o final);
  na edição, só os campos enviados mudam, **mas trocar um campo não secreto (a URL da conta) exige a chave no mesmo
  envio** (400 senão: o segredo guardado nunca é reaproveitado para outro destino); nunca vai para log, auditoria (só os nomes) nem aviso. **A URL da conta do
  ActiveCampaign** precisa ser pública: passa pela proteção SSRF da R9.1 ao salvar, ao testar e a cada chamada.
  **Testar antes de criar**: `POST /webhooks/entradas/testar-credencial {aplicativo, credencial}` chama o aplicativo e
  responde `{valida, mensagem}` sem gravar. **Testar a guardada**: `POST /webhooks/entradas/{id}/testar-credencial`.
  **"Buscar campos da integração"**: `POST /webhooks/entradas/{id}/buscar-campos` — ActiveCampaign:
  `GET {conta}/api/3/fields` (cabeçalho `Api-Token`; `contact.fields.<id>` com o título); ManyChat:
  `GET {MANYCHAT_API_URL}/fb/page/getCustomFields` (`Authorization: Bearer`; `custom_fields.<nome>`); Typeform: as
  perguntas do formulário escolhido (`<ref>`), `hidden.*` e `variables.*`. O resultado também fica em `camposBuscados`.
  Os endereços-base vêm de `TYPEFORM_API_URL` (padrão `https://api.typeform.com`) e `MANYCHAT_API_URL` (padrão
  `https://api.manychat.com`); nenhum teste nem ambiente de desenvolvimento chama API real.
- **R32.9 Autenticidade, Typeform e "precisa de atenção".** **Typeform**: o CRM gera um segredo, **registra o webhook no
  formulário escolhido** (`PUT /forms/{id}/webhooks/{tag}` com `url`, `enabled` e `secret`; a tag é `crmbrl-…`
  estável por integração) e confere `Typeform-Signature: sha256=<base64 do HMAC-SHA256 do corpo bruto>` em tempo
  constante; ausente ou inválida: 401 e recebimento com erro (sem reprocessamento). Escolher outro formulário remove o
  webhook do antigo; desativar a integração o mantém **desabilitado** (`enabled=false`); regenerar o token ou o segredo o
  registra de novo; excluir a integração o remove (falha só vai para o log técnico). `GET …/formularios`,
  `…/formularios/{formularioId}/campos` e `POST …/sincronizar` ajudam o assistente. O resultado do registro fica em
  `configuracao.webhookRegistrado` e `configuracao.webhookErro`. Uma **variável** do formulário (`variables.etapa`,
  `variables.status`, `variables.dono`) serve para o modo atualizar (R32.4). **Credencial recusada** (401/403 do
  aplicativo: token expirado, revogado, chave inválida): a integração passa a **"precisa de atenção"**
  (`precisaAtencao`, `atencaoMotivo`, `situacao: PRECISA_ATENCAO`), é auditada e **os Admins são notificados**
  (`integracao.precisa_atencao`, uma vez por ocorrência, reaproveitando as notificações); trocar a credencial (ou um teste
  que passa) limpa a situação. Falha de rede ou 5xx do aplicativo não marca atenção.
- **R32.10 Typeform: formulário.** O assistente lista os formulários (`GET /forms`, até 200, com busca) e as perguntas
  (`GET /forms/{id}`, inclusive as de grupos); a escolha é `PATCH {configuracao: {formularioId}}`, que registra o
  webhook (R32.9). Respostas repetidas (mesmo `event_id`) são tratadas como quaisquer recebimentos nesta fatia; a
  idempotência por evento é a da H2 (`ItemRecebido.chaveDoEvento` já existe para ela).
- **R32.11 Aplicativos da H2 e interface do adaptador.** O Facebook Lead Ads (R32.14) e as plataformas de curso
  (R32.15) entraram na H2: todos os aplicativos do enum têm adaptador e `disponivel: true`. A interface do adaptador
  recebe a query string (autenticidade da Kiwify) e devolve a chave de idempotência do evento.
- **R32.12 Saída no estilo do Clint.** O destino de saída ganha o **formato** `CLINT` (o `ENVELOPE_CRM` da R9.3 segue
  como padrão), que estende a R9 sem mudar a fila, as tentativas, o histórico de entregas, a proteção SSRF nem a
  desativação automática (a R9.4: 20 falhas seguidas; o Clint desativa com 3, diferença registrada). Campos do destino:
  `formato`, `metodo`, `gatilhos` e `campos`; `eventos` fica vazio. **Gatilhos**: `NEGOCIO_CRIADO`, `ENTRA_NA_ETAPA`
  (exige `etapaId`; vale na criação nela e ao ser movido para ela), `MUDA_DE_ETAPA` e `MUDA_DE_STATUS` (ganho, perdido ou
  reaberto; com `status` opcional), cada um com **filtro de funil** (`funilId`, o da etapa em `ENTRA_NA_ETAPA`). Uma
  entrega por destino e evento. **Envio**: `POST` com `Content-Type: application/json` (só os campos escolhidos, na forma
  `{ identificador: valor }`) ou `GET` (os campos viram parâmetros da URL, lista separada por vírgula, vazio para
  ausente, sem corpo nem `Content-Type`). **Campos**: `GET /webhooks/saidas/formato-clint` lista os gatilhos, os campos
  (contato: id, nome, e-mail, telefone, empresa, cargo, etiquetas; negócio: id, título, valor, valor recorrente, status,
  motivo da perda, origem, detalhe, criado em; funil e etapa, com a etapa anterior; dono: id, nome, e-mail e
  identificador nas integrações; UTMs; gatilho e quando), cada um com o **identificador sugerido e editável**, mais
  `contato.camposPersonalizados.<chave>` e `negocio.camposPersonalizados.<chave>`. Os valores de negócio, funil, etapa,
  dono, UTMs e contato são os **do momento do evento**; empresa, cargo, etiquetas e campos personalizados são lidos na
  entrega. Os cabeçalhos `X-CRM-*` seguem e a assinatura cobre `timestamp + "." + corpo` (no GET, o corpo é a query
  string acrescentada). O teste do destino envia `evento=webhook.teste` e `mensagem`. Validações (400): sem gatilho ou sem
  campo, etapa inexistente ou de outro funil, origem desconhecida, identificador repetido ou inválido, `eventos` no
  formato Clint, `gatilhos`, `campos` ou `GET` no envelope.
- **R32.13 Acesso e auditoria.** Tudo da R32 é **só do Admin** (como o módulo `/integracoes`): catálogo, integrações,
  credenciais, histórico e saída; os demais papéis recebem 403. Ator da auditoria: `WEBHOOK` (o nome da integração, como
  na R8). A auditoria registra a criação, a edição (com o formulário e se a credencial foi trocada, nunca o valor),
  quando a integração passa a precisar de atenção e quando volta a funcionar. Sem dependências novas: as APIs de
  terceiros são chamadas por `fetch`, com o endereço-base em variável de ambiente.

- **R32.14 Facebook Lead Ads.** Aplicativo `FACEBOOK_LEAD_ADS` (entrega por **API**: a Meta avisa o CRM e o CRM busca o
  lead; o endereço público `POST /webhooks/entrada/{token}` da integração existe como nas outras, mas **recusa** (401)
  qualquer envio direto). Não tem credencial por integração: o acesso vem de uma **conexão** (`conexoes_facebook`,
  Admin) com o **app da Meta** (ID e segredo, cifrados, R10.3) e as **páginas**. A integração guarda só a escolha em
  `configuracao`: `conexaoId`, `paginaId` e `formularioId` (obrigatórios ao criar), mais `paginaNome`,
  `formularioNome`, `assinatura`, `assinaturaErro`, `reconciliarDesde` e `reconciliadoAte`, que o CRM mantém. Várias
  integrações por funil, por página e por formulário (o mesmo formulário pode alimentar funis diferentes: cada integração
  recebe o seu lead).
  **Conexão.** (a) *"Entrar com o Facebook"*: `POST /webhooks/facebook/oauth/iniciar` (corpo `{appId, appSecret}` ou
  `{canalId}`, ou `{conexaoId}` para reconectar) cria a conexão e devolve a URL do diálogo (`META_DIALOGO_URL`, padrão
  `https://www.facebook.com`) com os escopos `leads_retrieval`, `pages_show_list`, `pages_read_engagement`,
  `pages_manage_metadata`, `pages_manage_ads`, `ads_management` e `business_management` e um `state` **assinado** (HMAC
  com a chave de criptografia, levando o Admin que iniciou o login: é o ator da auditoria do retorno; Admin desligado
  depois disso torna o retorno `state_invalido`), **de uso único** (o hash fica na conexão e é consumido de forma atômica) e **válido por 10
  minutos**. A Meta devolve o navegador a `GET /publico/facebook/oauth/retorno` (público; o `state` é a prova): o CRM
  troca o `code` e o token curto por um de **longa duração** (~60 dias), lê as páginas com o **token de cada uma** (que não
  expira junto) e redireciona (302) para a tela de Integrações: `URL_PUBLICA/integracoes?facebook=conectado|cancelado|erro
  &conexao=<id>[&motivo=<código>&mensagem=<texto>]`, com `motivo` `state_invalido`, `state_vencido`, `state_usado`,
  `sem_codigo`, `meta_recusou` ou o `error` da Meta (`access_denied` = cancelado). State inválido, vencido ou repetido não
  troca nada. (b) *Token de página colado* (sem OAuth, para ambiente sem domínio público): `POST
  /webhooks/facebook/conexoes/token-de-pagina` confere o token na Meta (`/me` ou a página informada). O ID e o segredo do
  app continuam obrigatórios (o segredo confere a assinatura do webhook) e podem ser **reaproveitados de um canal
  Messenger ou Instagram** (`canalId`; o segredo é copiado e nunca devolvido; `GET /webhooks/facebook/canais`). Tokens,
  segredo e páginas nunca saem da API (a resposta só traz o segredo mascarado), nem vão para log, auditoria ou
  recebimento. `GET /webhooks/facebook/configuracao` traz o endereço de retorno que o Admin cadastra no app da Meta.
  Excluir a conexão (409 enquanto há integração) apaga os tokens. Conexões cujo login nunca terminou somem em 1 dia.
  **Token de verificação do webhook de páginas.** Cada conexão tem o seu, aleatório, gerado na criação (e, uma vez, na
  primeira leitura das conexões anteriores, com auditoria `conexao_facebook.token_verificacao_gerado`), guardado
  **cifrado** (`token_verificacao_cifrado`, R10.3). A conexão devolve ao Admin `webhook: {url, tokenVerificacao,
  campos: ['leadgen']}` (como o WhatsApp oficial, R28): `url` é `URL_PUBLICA/api/v1/publico/meta/webhook` e o token é
  mostrado inteiro, para colar em Webhooks > Page no app da Meta. O desafio `GET /publico/meta/webhook` (R14) passa
  também com o token de **qualquer conexão do Facebook ativa** (comparação em tempo constante), sem precisar de canal
  Messenger, Instagram ou WhatsApp oficial; token errado ou de conexão excluída continua 403.
  **Escolhas.** `GET /webhooks/facebook/conexoes/{id}/paginas` (`?atualizar=true` pergunta de novo à Meta),
  `…/paginas/{pagina}/formularios` (`?busca`) e `…/formularios/{formulario}/perguntas` (cada pergunta como `{caminho: chave,
  rotulo, tipo}`, mais os metadados `leadgen_id`, `created_time`, `page_id`, `form_id`, `ad_id`, `ad_name`, `adset_id`,
  `adset_name`, `campaign_id`, `campaign_name`, `platform` e `is_organic` com `tipo: "metadado"`); a integração criada
  também responde `buscar-campos`, `formularios` e `formularios/{id}/campos`. Criar confere que a conexão terminou o
  login e que o formulário existe na página.
  **Assinatura da página.** Com a integração ativa, o CRM assina o campo `leadgen` da página (`POST
  /{página}/subscribed_apps`) **preservando os campos que o app já assina** (ex.: mensagens do Messenger) e só assina se
  ainda não está assinado. Desativar, trocar de página ou excluir solta o `leadgen` **somente se nenhuma outra integração
  ativa usa a mesma página**, inclusive por outra conexão do mesmo app, pois a assinatura da Meta é por app e página
  (os outros campos ficam; sem nenhum, o app sai da página). Falha da Meta não derruba a
  edição: fica em `configuracao.assinaturaErro`.
  **Recebimento.** O roteador Meta (`POST /publico/meta/webhook`) trata `object: page` com `changes[].field = leadgen`: confere
  `X-Hub-Signature-256` com o segredo do app **da conexão da integração** (sem a assinatura certa, 401; sem integração
  ativa para a página e o formulário, 200 sem fazer nada) e enfileira um job por integração. O job busca o lead
  (`GET /{leadgen_id}` com o token da página, no cabeçalho `Authorization`) e entrega ao **processamento comum** (R8.4,
  R32.3): um recebimento `RECEBIDO` com o corpo normalizado (uma chave por pergunta, `full_name`, `email`, `phone_number`
  e as personalizadas; várias opções viram texto com vírgula; `p:` do telefone sai; sem `full_name`, junta `first_name` e
  `last_name`; mais `leadgen_id`, `page_id`, `form_id`, `ad_id`, `ad_name`, `adset_*`, `campaign_*`, `platform`,
  `is_organic`, `created_time` quando existem) e a fila `webhooks-entrada.processar`, **com a mesma ação, modo,
  mapeamento e distribuição das demais integrações**. O modelo pronto mapeia `full_name`, `email`, `phone_number`,
  `company_name`, `job_title` e a campanha, o anúncio e a plataforma como UTM `campaign`, `content` e `source`.
  **Sem repetir:** a chave `(integração, leadgen_id)` (`leads_facebook`) é gravada na mesma transação do recebimento: o
  mesmo `leadgen_id` (webhook duplicado, webhook mais reconciliação) nunca cria um segundo recebimento.
  **Reconciliação.** A cada 15 minutos (pg-boss, fila `facebook.reconciliar`) cada integração ativa lista os leads do
  formulário criados desde a última conferência (menos 30 minutos de folga; a primeira vez começa na ativação, e nunca
  olha mais de 14 dias para trás) e entrega os que o webhook não trouxe, como origem `RECONCILIACAO`. Integração inativa
  não é conferida. A listagem lê até 20 páginas de 100 leads: se parar no limite, o marco só avança até o último lead
  lido quando a Meta devolve em ordem crescente (senão não avança), com aviso nos logs, para nenhum lead ficar de fora.
  **Roteador:** no mesmo POST, a assinatura dos `leadgen` que não confere não derruba as entradas de Messenger e
  Instagram assinadas pelo app do canal; o 401 só sai se nenhum ramo do corpo for autêntico.
  **Atenção.** Token recusado (código 190 etc.) ou permissão negada pela Meta (códigos 10, 200–299 e 100/33:
  `leads_retrieval`, "Leads Access" na Central de Leads, função na página) deixam a integração (e, no caso do token, a
  conexão) em **precisa de atenção**, com a orientação, auditoria e **aviso aos Admins** (uma vez por ocorrência, R32.9).
  Um novo login na conexão, ou uma conferência que passa, limpa a situação; o lead que ficou para trás entra pela
  reconciliação. Falha passageira (rede, 5xx, limite da Meta) repete o job (até 4 retentativas) e não marca atenção.
  **Ajuda e Meta real.** O assistente orienta a liberar o CRM em "Leads Access" na Central de Leads; o app precisa de
  `leads_retrieval` aprovado (App Review) para ler leads de verdade. Nesta onda o fluxo é testado só com a Meta falsa.

- **R32.15 Plataformas de curso: Hotmart, Kiwify e Eduzz.** Aplicativos `HOTMART`, `KIWIFY` e `EDUZZ` (entrega por
  **webhook**, JSON, sem credencial). Cada um é um adaptador (`src/webhooks/aplicativos/{hotmart,kiwify,eduzz}.ts`, mais
  `cursos.ts` com a tabela de eventos) e entra no **mesmo processamento** das demais integrações (R8.4, R32.3, R32.6).
  **Autenticidade** (o segredo da integração é **opcional** nas três; sem segredo, o endereço secreto é a única proteção;
  com segredo, ausente ou diferente dá 401 e o recebimento fica `ERRO` sem reprocessamento, como R32.9; todas as comparações
  em tempo constante): **Hotmart**, o cabeçalho `X-HOTMART-HOTTOK` igual ao hottok informado (sem HMAC); **Kiwify**, o
  parâmetro `signature` da **query string** (o endereço aceita query) igual ao HMAC-SHA1 em hexadecimal do **corpo bruto**
  com o token do webhook como chave (maiúsculas valem); **Eduzz**, o cabeçalho `x-signature` igual ao HMAC-SHA256 do
  corpo bruto com a chave de acesso, em **hexadecimal ou base64** (o prefixo `sha256=` é tolerado). O **`ping`** da
  Eduzz (`event: ping` ou `data.message: ping`), depois de conferida a assinatura, responde 202 `{status: "IGNORADO"}` e
  fica no histórico como ignorado, **sem ir para a fila e sem criar nada**.
  **Evento, produto e chave.** O adaptador entrega ao mapeamento o corpo mais um bloco `calculado` (Hotmart: `telefone`
  com o DDI e `transacao`; Kiwify: `valor` em reais e `transacao`; Eduzz: `valor` pago ou da fatura e `transacao`) e
  devolve por item o **código do evento**, os **produtos** e a **chave de idempotência**. Códigos: Hotmart, o `event`
  (`PURCHASE_APPROVED`, `PURCHASE_BILLET_PRINTED`, `PURCHASE_OUT_OF_SHOPPING_CART`, `SUBSCRIPTION_CANCELLATION`…); Kiwify, o
  `webhook_event_type` (`order_approved`, `billet_created`, `pix_created`, `order_rejected`, `order_refunded`, `chargeback`,
  `subscription_canceled|late|renewed`), deduzido do `order_status` quando falta e `abandoned_cart` para o corpo sem
  pedido nem status (o carrinho); Eduzz, o `event` (`myeduzz.invoice_*`, `sun.cart_abandonment`, `myeduzz.contract_*`),
  com `myeduzz.contract_updated` virando `myeduzz.contract_canceled` (`contract.status = canceled`) ou
  `myeduzz.contract_late` (`late`, `defaulter`, `suspended`). **Valores:** Hotmart e Eduzz em reais; os da Kiwify chegam em
  centavos [INFERIDO] e o modelo divide por 100. **Chaves** (R32.15, idempotência): Hotmart, o `id` do evento, ou a
  transação mais o evento quando não há `id`; Kiwify, `order_id` mais o tipo do evento (no carrinho, o `id`); Eduzz, o `id`
  do evento, ou `data.id` mais o evento.
  **Modelo de mapeamento** (`DO_APLICATIVO`): nome, e-mail e telefone do comprador (Hotmart `data.buyer` ou
  `data.subscriber`; Kiwify `Customer` ou `customer` e, no carrinho, a raiz; Eduzz `data.buyer` ou `data.customer`),
  **título** = nome do produto, **valor**, UTMs (Hotmart: `origin.src` e `origin.sck` como fonte e campanha; Kiwify:
  `TrackingParameters`/`tracking`; Eduzz: `data.utm` e, no carrinho, `data.tracker`) e os campos do **negócio**
  `produto`, `oferta`, `transacao`, `forma_de_pagamento` e `plano`. Onde a referência marca [INFERIDO] (chaves
  `Customer`/`Product`/`Commissions`/`TrackingParameters` da Kiwify, o carrinho dela, o contrato da Eduzz sem comprador,
  o cancelamento deduzido do `contract_updated`), o adaptador aceita as variações do enviador de exemplos do apoio
  (`test/fixtures/cursos-apoio.json`) e o corpo fica no histórico para o Admin ajustar o mapeamento.
  **Tabela de eventos** (`configuracao.eventos`, editada por `PATCH` e gravada com os padrões na criação): para cada
  código, `{ acao, etapaId?, motivoPerda?, etiquetas }`. `IGNORAR`: nada (`IGNORADO` com o motivo). `ABRIR`: cria ou
  atualiza o negócio aberto do comprador na `etapaId` (sem ela, a etapa de entrada da integração; é preciso uma etapa
  **aberta do funil da integração**, 400 senão); com negócio aberto no funil, o move e atualiza valor e produto (R5.6, sem
  duplicar). `GANHO`: marca o negócio aberto como ganho com valor e produto (sem negócio aberto, cria e ganha; as passagens
  da R5.7 rodam). `PERDIDO`: perde com o `motivoPerda` da regra (ou o motivo padrão da integração, R5.5) o negócio **da
  mesma transação** (aberto ou ganho, pelo campo `transacao`) e, sem ele, o **aberto mais recente** do comprador; nunca cria
  contato nem negócio (sem alvo, `IGNORADO`) e não reescreve título nem valor. `ETIQUETAR`: só soma as etiquetas ao
  contato (que precisa existir), sem tocar no negócio. Em todas as ações (menos `IGNORAR`) as `etiquetas` da regra somam ao
  contato (sem repetir). Evento fora da tabela e sem padrão: `IGNORADO` ("não está na tabela de eventos"). Carrinho e
  assinatura **sem e-mail nem telefone** do comprador ficam `IGNORADO` (não são erro). O alvo `CONTATO` só etiqueta; os modos
  `CRIAR` (cada compra cria negócio) e `ATUALIZAR` (sem contato, ignora) valem como em R32.3. O Admin pode acrescentar
  códigos novos à tabela. A resposta do catálogo (`eventos` do aplicativo) traz os eventos com nome amigável, grupo
  (`COMPRA`, `PAGAMENTO_PENDENTE`, `CARRINHO`, `POS_VENDA`, `ASSINATURA`), a ação padrão e os **modelos prontos**:
  `VENDAS` (compra aprovada → ganho com valor; carrinho abandonado e boleto ou Pix gerado → aberto na etapa inicial;
  reembolso e chargeback → etiqueta e perda com motivo; assinatura cancelada, atrasada, renovada e troca de plano → só
  etiqueta; o resto ignorado), `SO_COMPRAS` e `RECUPERACAO` (aprovada, carrinho, boleto, Pix e recusada). Mudar o funil da
  integração limpa as etapas escolhidas da tabela.
  **Filtro por produto** (`configuracao.produtos`, lista de ids ou nomes sem diferenciar maiúsculas; vazia = todos):
  o item cujo produto não consta é `IGNORADO` ("Produto fora do filtro desta integração"); o carrinho da Eduzz só traz ids.
  **Idempotência por evento.** Cada item com chave é conferido antes de aplicar: se outro recebimento **da mesma
  integração** já tem um item `PROCESSADO` com a mesma chave (`resultados[].chave`, sem coluna nova), o item é `IGNORADO`
  ("Evento repetido: já foi processado (recebimento …)") e nada é criado nem alterado. Uma trava consultiva por integração
  e chave faz envios simultâneos do mesmo evento processarem um só; um evento que deu `ERRO` pode ser reenviado e
  processar. Vale também para o **Typeform** (chave = `event_id`, R32.10): a resposta repetida não cria outro negócio.
  O histórico mostra o `evento` e a `chave` de cada item.
- **R32.16 Saída no estilo do Clint: negócio criado direto na etapa.** O gatilho `ENTRA_NA_ETAPA` (R32.12) dispara
  também quando o negócio é **criado** na etapa escolhida (pela API, por integração, importação ou automação), além de
  quando é movido para ela, e **uma vez só** por negócio e destino: um destino com `NEGOCIO_CRIADO` e `ENTRA_NA_ETAPA` da
  mesma etapa recebe uma entrega pela criação; negócio criado em outra etapa não dispara.

- **R32.17 Histórico e integração excluída.** Excluir uma integração (R8.1) tira os recebimentos dela do histórico
  (`GET /webhooks/recebimentos`, inclusive com filtro por aplicativo), do detalhe e do reprocessar: a lista e o
  detalhe sempre concordam (404 para o recebimento e para `integracaoId` da excluída). Os registros não são apagados
  na hora: o corpo e os resultados ficam no banco até a retenção de 90 dias (R8.6) e a anonimização do contato
  (R4.6) continua alcançando-os. Integração **desativada** não é excluída: o histórico dela segue visível.

- **R32.22 Apps de login (Configurações, só Admin).** O app de cada serviço com "Entrar com…" (Meta, Typeform e RD
  Station) é cadastrado **uma vez**, em Configurações > Apps de login, e não em variável de ambiente: tabela
  `apps_de_login` (uma linha por serviço, enum `META` | `TYPEFORM` | `RD_STATION`) com `clientId` visível e segredo
  **cifrado** (R10.3), nunca devolvido (só mascarado). Rotas (`GET|PUT|DELETE /configuracoes/apps-de-login[/{aplicativo}]`,
  só Admin): `GET` devolve sempre os três, com `configurado`, `clientId`, `segredoMascarado`, `enderecoDeRetorno` (a
  cadastrar no app do serviço: `…/publico/facebook/oauth/retorno` na Meta e `…/publico/conexoes/oauth/retorno` nos
  outros), `emUso` (conexões, canais e integrações), `escopos`, `atualizadoEm`/`atualizadoPor` e, na Meta, o `webhook`
  de páginas (`url`, `tokenVerificacao` e o campo `leadgen`). `PUT {clientId, segredo?, confirmarTroca?}`: o segredo é
  obrigatório na primeira gravação e ao trocar o `clientId` (o guardado é do app anterior); nas demais, ausente mantém o
  atual; sem mudança nada é regravado nem auditado. **Meta:** o `clientId` é numérico e o par é conferido na Graph
  (`GET /{app-id}?fields=id,name&access_token={id}|{segredo}`): a Meta recusar dá **422** ("A Meta não reconheceu este
  par") e nada é gravado. **Trocar o `clientId` de um app em uso** sem `confirmarTroca: true` dá **409** com
  `detalhes.emUso`; com a confirmação, as conexões do Facebook e os canais Messenger/Instagram marcados com o app (e as
  conexões de Typeform e RD Station, que perdem os tokens do app antigo) ficam "precisa de atenção — o app mudou,
  conecte de novo" e as integrações delas também (aviso aos Admins, uma vez). **Trocar só o segredo** leva o novo às
  cópias marcadas, na mesma transação. `DELETE` dá **409** enquanto houver conexão ou canal usando o app (e 404 se não
  está cadastrado). **Cópias:** as conexões do Facebook e os canais criados com o app das Configurações **copiam** ID e
  segredo, como já faziam, e ganham a marca `appDasConfiguracoes` (coluna na conexão, chave em `canais.configuracao`);
  conexões e canais antigos, com app próprio, ficam como estão. **Auditoria:** `app_de_login.configurado`, `.atualizado`
  (a lista dos campos alterados e as contagens) e `.removido`; nunca o ID, o segredo nem o token. **Webhook de páginas:** o
  desafio GET (`hub.verify_token`) aceita também o token de verificação do app da Meta (gerado na primeira gravação,
  cifrado, estável nas demais), além dos de cada canal e conexão; a assinatura `X-Hub-Signature-256` continua conferida
  com o segredo da conexão ou do canal (a cópia).
- **R32.23 Login em outra janela (Facebook, Typeform e RD Station).** Todo `oauth/iniciar` recebe `modo`: `janela` ou
  `pagina` (padrão, para não quebrar quem usa a API). Em `janela`, o diálogo da Meta leva `display=popup` e os retornos
  públicos redirecionam (302) para a página do front `/retorno-login?app=<facebook|typeform|rd-station>&resultado=<conectado|cancelado|erro>&conexao=<id>[&motivo=…&mensagem=…]`
  (a mesma base `URL_PUBLICA` que os retornos já usavam); em `pagina`, como antes (`/integracoes?facebook=…`, e
  `?typeform=…` ou `?rd-station=…` para os outros). O modo, o Admin e o serviço vão **dentro do `state`** assinado; um
  `state` inválido ou vencido ainda escolhe o destino certo pelo que está escrito nele (sem conferir a assinatura, só
  para escolher entre dois destinos fixos), então **não há redirecionamento aberto**: nenhum parâmetro do retorno vira
  endereço. O `state` continua assinado (HMAC com a chave de criptografia, um domínio por tipo de conexão), de uso
  único (o hash fica na conexão, consumido de forma atômica), válido por 10 minutos e vinculado ao Admin que iniciou
  (desligado ou rebaixado antes do retorno: `state_invalido`; reconectar a mesma conexão invalida o `state` anterior:
  `state_usado`). Cancelar no diálogo volta como `resultado=cancelado` e `motivo` igual ao `error` do serviço
  (`access_denied`). Motivos de erro: `state_invalido`, `state_vencido`, `state_usado`, `sem_codigo`, `meta_recusou` (Facebook),
  `servico_recusou` e `servico_indisponivel` (Typeform e RD, com `mensagem`) e `app_nao_cadastrado`. A tela do front avisa o
  assistente pela janela e consulta `GET /conexoes-aplicativo/{id}` (ou a conexão do Facebook) como reserva.
- **R32.24 Facebook Lead Ads com o app das Configurações.** `POST /webhooks/facebook/oauth/iniciar` e
  `POST /webhooks/facebook/conexoes/token-de-pagina` aceitam ficar **sem** `appId`, `appSecret` e `canalId`: usam o app
  `META` das Configurações (cópia do ID e do segredo + a marca `appDasConfiguracoes`, R32.22). Sem o app cadastrado,
  **422** com "O app da Meta ainda não foi cadastrado. Cadastre-o em Configurações > Apps de login."
  (`detalhes.appNaoCadastrado`). Os campos antigos seguem aceitos por compatibilidade (e não ganham a marca); só o ID, ou
  só o segredo, continua sendo erro 400. `GET /webhooks/facebook/configuracao` traz `appCadastrado`; a conexão traz
  `appDasConfiguracoes`. **Canais Messenger e Instagram** (`POST /meta/canais`) também são criados sem `appId` e
  `appSecret` quando o app está cadastrado (cópia + marca; 422 sem o app); informar o par é "usar outro app" (sem
  marca); informar só um dos dois é 400. Editar o canal sem tocar no app mantém a marca; informar o app a tira.
- **R32.25 Typeform por login.** Tabela `conexoes_aplicativo` (`TYPEFORM` ou `RD_STATION`): nome, conta (e-mail ou
  apelido devolvido pelo serviço), tokens cifrados `{access, refresh}`, `expiraEm`, o `state` em andamento (hash e
  validade), `precisaAtencao` com o motivo, criador, datas e exclusão lógica. Rotas só do Admin: `GET /conexoes-aplicativo[?aplicativo=]`,
  `GET /conexoes-aplicativo/{id}`, `POST /conexoes-aplicativo/oauth/iniciar {aplicativo, nome?, conexaoId?, modo?}` (devolve
  `{conexaoId, urlDialogo, expiraEm, enderecoDeRetorno}`; 422 se o app do serviço não foi cadastrado; `conexaoId`
  reconecta uma conexão do mesmo aplicativo) e `DELETE /conexoes-aplicativo/{id}` (**409** se uma integração a usa; apaga
  os tokens). O retorno é **público** (`GET /publico/conexoes/oauth/retorno`, sem sessão nem `Origin`; o `state` é a
  prova; resposta 302, `Cache-Control: no-store`). O diálogo é `{TYPEFORM_DIALOGO_URL}/oauth/authorize` com os escopos
  `accounts:read forms:read webhooks:read webhooks:write offline`; a troca do `code` e a renovação são
  `POST {TYPEFORM_API_URL}/oauth/token` em `application/x-www-form-urlencoded`, por `fetch` com tempo limite, **sem seguir
  redirecionamentos** e com leitura de resposta limitada a 1 MB (as mesmas chamadas das integrações). **Renovação:** o
  token vencido (folga de 60 s) é renovado antes do uso e, depois de um 401, renova-se e repete-se **uma vez**; o Typeform
  troca o refresh a cada renovação (o anterior morre), então a renovação é serializada por conexão (trava no banco) e o
  refresh novo é gravado junto. Renovação recusada (4xx do serviço), conexão sem token ou app descadastrado: a conexão e as
  integrações dela ficam "precisa de atenção" ("conecte o Typeform de novo"), com um aviso aos Admins; falha passageira
  (rede, 5xx) não marca nada. Entrar de novo na conexão limpa a atenção das integrações e registra o webhook outra vez. **Integração Typeform:** a
  credencial é o **token pessoal** (`credencial.token`, como antes) **ou** `configuracao.conexaoId`, nunca os dois (400);
  escolher a conexão apaga o token e voltar ao token exige informá-lo. Com a conexão, listar formulários, buscar campos,
  testar, registrar e remover o webhook usam o token dela. A conexão escolhida precisa existir (404), ser do aplicativo e ter
  terminado o login (422). Tokens e segredos nunca vão a resposta, auditoria nem log (`conexao_aplicativo.criada`,
  `.conectada`, `.precisa_atencao` e `.excluida`, só com o serviço e a conta).
- **R32.26 RD Station por login.** Conexão `RD_STATION` em `conexoes_aplicativo` (R32.25), com o OAuth do RD Station Marketing:
  diálogo `{RD_STATION_DIALOGO_URL}/auth/dialog?client_id&redirect_uri&state`; troca `POST {RD_STATION_API_URL}/auth/token?token_by=code`
  (JSON `{client_id, client_secret, code}`) e renovação `POST /auth/token` (JSON com `refresh_token`); nome da conta por
  `GET /marketing/account_info` (se falhar, a conexão fica com o nome padrão); excluir a conexão pede `POST /auth/revoke`
  (melhor esforço). **Integração com conexão:** ao **ativar**, o CRM **cria o webhook no RD pela API**
  (`POST /integrations/webhooks`: `event_type` `WEBHOOK.CONVERTED` ou `WEBHOOK.MARKED_OPPORTUNITY` conforme
  `configuracao.gatilho` = `CONVERSAO` (padrão) | `OPORTUNIDADE`, `entity_type: CONTACT`, `event_identifiers` com as
  `configuracao.conversoes` (só na conversão; vazio = todas), `url` da integração, `http_method: POST`, `include_relations:
  [COMPANY, CONTACT_FUNNEL]` e, se a integração tem chave, `auth_header` (o cabeçalho configurado, `X-RD-Chave` por
  padrão) e `auth_key`), guarda o `uuid` em `configuracao.webhookRegistrado` (com uma assinatura em hash do que enviou: nunca o
  endereço nem a chave) e **remove** (`DELETE /integrations/webhooks/{uuid}`, 404 vale como removido) ao desativar ou excluir
  a integração. Mudar o gatilho, as conversões, a conexão, o cabeçalho, a chave (definir ou remover) ou o endereço (regenerar
  token) recria o webhook; mudar o nome não. O resultado fica em `webhookRegistrado` e `webhookErro`; `POST /webhooks/entradas/{id}/sincronizar`
  tenta de novo. O RD valida o endereço antes de criar (responde **401** e não cria se o endereço não responder 2xx):
  esse 401 **depois** de renovar o token vira `webhookErro` explicando (endereço público com HTTPS, permissão de
  webhooks), sem marcar a conexão. Sem conexão a integração segue **manual** (o Admin cola o endereço no RD, como antes).
  **Uma sincronização por vez e sem webhook em dobro:** `sincronizar` trava por integração (trava do banco, solta no fim) e,
  antes de criar, **lista** os webhooks do RD (`GET /integrations/webhooks`) e apaga os que já apontam para o endereço da
  integração (resposta de criação perdida, duas abas, retentativa), para o RD não enviar cada conversão duas vezes.
  **Remoção que falha** (RD fora do ar, conexão recusada) ao excluir a integração: ela, já excluída, guarda o `uuid` e
  `webhookRemocaoPendente`; o CRM tenta de novo a cada 15 minutos e ao excluir a conexão. Enquanto houver remoção pendente
  a conexão **não** é excluída (409 com `detalhes.pendencias`: integração e id do webhook), a não ser com
  `?descartarPendencias=true` (o webhook fica no serviço). O mesmo vale para o Typeform. A renovação do token só grava se
  a conexão continua como foi lida (um login novo ou a troca do app durante a chamada prevalecem).
  **Campos:** "buscar campos" (`POST /webhooks/entradas/{id}/buscar-campos`) lê `GET /platform/contacts/fields` e devolve
  `{caminho, rotulo, tipo}` (o `company_name` vira o caminho `company`; sem conexão, 422). **Formato do recebimento:** o
  webhook criado pela API envia um objeto único `{event_type, entity_type, event_identifier, timestamp, event_timestamp,
  contact: {uuid, email, name, cf_*, tags, company: {name}, funnel: {…}}}`; o normalizador põe o `contact` na raiz do item
  (`name`, `email`, `cf_*`…), reduz `company` ao nome, mantém `funnel` e os dados do evento, e os formatos anteriores
  (`leads[]`, `payload`, lead único) seguem valendo.

### Matriz de acesso — Integrações: aplicativos

| Recurso                                                                                               | Admin                                                        | C-level | Líder   | Membro  | Marketing |
| ----------------------------------------------------------------------------------------------------- | ------------------------------------------------------------ | ------- | ------- | ------- | --------- |
| Catálogo, integrações, credencial, busca de campos, campos recebidos e endereço (R32.1, R32.7–R32.10) | ✓                                                            | — (403) | — (403) | — (403) | — (403)   |
| Histórico de recebimentos, detalhe e reprocessar (R32.7)                                              | ✓                                                            | —       | —       | —       | —         |
| Conexões, páginas, formulários e login do Facebook Lead Ads (R32.14)                                  | ✓                                                            | —       | —       | —       | —         |
| Apps de login, conexões de aplicativo por login e o login do Facebook sem app digitado (R32.22–R32.26)  | ✓                                                            | —       | —       | —       | —         |
| Retorno do login do Typeform e do RD Station (`GET /publico/conexoes/oauth/retorno`)                  | sem login: `state` assinado de uso único, de 10 minutos, do Admin que iniciou (R32.23, R32.25) |         |         |         |           |
| Destinos de saída no formato Clint (R32.12)                                                           | ✓                                                            | —       | —       | —       | —         |
| Identificador nas integrações do usuário (R32.4)                                                      | ✓ (edita)                                                    | —       | —       | —       | —         |
| Endereço público de recebimento (`POST /webhooks/entrada/{token}`)                                    | sem login: token, mais a autenticidade do aplicativo (R32.9) |         |         |         |           |
| Retorno do login do Facebook (`GET /publico/facebook/oauth/retorno`) e webhook `leadgen` (roteador Meta) | sem login: `state` assinado de uso único · `X-Hub-Signature-256` do app (R32.14) |         |         |         |           |

### Cenários de aceitação (Onda H, H1: integrações e aplicativos)

316. O catálogo traz os 12 aplicativos em ordem alfabética, só o Admin o vê, e os da H2 não se criam (R32.1).
317. O webhook sem aplicativo continua igual: Webhook, negócio, criar ou atualizar, reconversão no mesmo endereço, e o
     endereço reabre para o assistente (R32.1, R8.5).
318. Elementor com Advanced Data (formulário aninhado), sem ele e em JSON criam o negócio, com UTMs dos campos ocultos (R32.2).
319. RD Station com `leads[]`: cada lead é processado, o resultado fica por lead e reprocessar refaz só o que falhou (R32.6).
320. RD Station com chave no cabeçalho: sem a chave 401, com a chave 202, e a chave não fica guardada (R32.9).
321. ActiveCampaign: `contact[…]` em formulário cria o negócio; "Buscar campos" dá nome aos campos; a credencial nunca
     volta inteira; os campos recebidos vêm mascarados (R32.2, R32.7, R32.8).
322. Credencial inválida: "precisa de atenção", aviso ao Admin uma vez, filtro da lista, e trocar a credencial resolve (R32.9).
323. Testar a credencial antes de criar não grava nada (R32.8).
324. Great Pages e Lead Lovers com mapeamento digitado, em formulário e em JSON (R32.2).
325. ManyChat: Full Contact Data com `custom_fields` e `tags`; contato do Instagram sem e-mail e telefone dá o erro
     claro; "Buscar campos" lista os campos personalizados (R32.2, R32.5, R32.8).
326. Typeform: o CRM registra o webhook com segredo; resposta assinada cria o negócio; assinatura inválida, adulterada ou
     ausente é recusada com 401 e erro registrado (R32.9).
327. Typeform: formulários e perguntas, trocar de formulário remove o webhook do antigo, desativar o desabilita, regenerar
     o token o registra de novo, excluir o remove (R32.9, R32.10).
328. Typeform com token expirado: "precisa de atenção", aviso ao Admin, sem segredo em auditoria, e o token novo recupera (R32.9).
329. Modo `CRIAR`: dois recebimentos criam dois negócios do mesmo contato (R32.3).
330. Criar ou atualizar: atualiza o aberto (etapa e valor mapeados) com reconversão; com o negócio ganho, cria outro (R32.3, R5.6).
331. Modo `ATUALIZAR`: sem contato ou sem negócio aberto fica `IGNORADO`; com negócio, atualiza etapa por posição, dono por
     identificador e por e-mail e status perdido com motivo (R32.3, R32.4, R5.5).
332. Alvo contato: cria só o contato; o segundo envio sobrescreve nome, cargo e campos; `ATUALIZAR` só acha (R32.3).
333. Etapa por nome sem acento, dono de outra área, status `won` e motivo padrão; valores desconhecidos viram avisos (R32.4, R32.5).
334. Perdido sem motivo não perde o negócio (aviso); status inicial `GANHO` e `PERDIDO` (este exige o motivo padrão) (R32.4, R5.5).
335. Identificador nas integrações: opcional, único sem diferenciar maiúsculas (409), editável pelo Admin (R32.4).
336. Histórico com filtros por aplicativo, integração, status e data; detalhe, reprocessar e acesso só do Admin (R32.7).
337. Saída do Clint em POST: "entra na etapa X" com filtro de funil envia só os campos escolhidos, com os identificadores
     editados, assinada, e o destino com outro funil não recebe (R32.12).
338. Saída do Clint em GET: campos na URL, sem corpo; "muda de status" cobre perdido e reaberto, não o movimento comum;
     teste do destino e validações (R32.12).
339. O destino do Clint mantém a fila, as tentativas e o reenvio da R9; negócio criado por integração dispara "negócio criado" (R32.12, R9.4).
340. A URL da conta do ActiveCampaign em rede interna é recusada ao criar e ao testar, sem chamada nenhuma (R32.8, R9.1).
341. Anonimizar o contato de qualquer lead de um recebimento de vários itens apaga o corpo, a mensagem, os avisos e os itens
     dele (R4.6, R32.6).
342. Typeform, como no Clint: a variável com o nome de uma etapa (valor diferente de 0) leva o negócio a essa etapa
     (R32.4, R32.10).

### Cenários de aceitação (Onda H, H2: Facebook Lead Ads)

343. O catálogo traz o Facebook Lead Ads disponível (entrega por API, sem credencial por integração, com passo a passo e
     modelo); o endereço de retorno e os escopos vêm de `/webhooks/facebook/configuracao`; só o Admin acessa (R32.14).
344. O app da Meta pode ser reaproveitado de um canal Messenger: o canal aparece só com o ID do app, o segredo é copiado e
     nunca devolvido, e `canalId` não combina com `appId` (R32.14).
345. "Entrar com o Facebook": URL do diálogo em `META_DIALOGO_URL` com `state` assinado e escopos, troca do `code` por token
     de longa duração, páginas guardadas, retorno 302 à tela de Integrações e nenhum segredo ou token em resposta, auditoria
     ou banco legível (R32.14, R10.3).
346. `state` repetido, vencido (mais de 10 minutos), com a validade do banco vencida, adulterado ou de outra conexão não troca
     nada; login cancelado e `code` recusado voltam à tela com o motivo (R32.14).
347. Token de página colado: conferido na Meta, guardado cifrado e nunca devolvido; token recusado dá 422; conexão por token
     não se reconecta por OAuth (R32.14).
348. Páginas, formulários (com busca) e perguntas (chaves e metadados do lead); página fora da conexão dá 422, ids
     malformados 400, e token recusado marca a conexão como "precisa de atenção" (R32.14).
349. Criar a integração exige conexão, página e formulário válidos, assina o campo `leadgen` da página com o token dela e
     guarda os nomes; buscar campos e formulários funcionam pela integração (R32.14).
350. A assinatura acompanha a integração: preserva os campos já assinados, só sai quando nenhuma outra integração ativa
     usa a página, e acompanha ativar, desativar, trocar de página e excluir (R32.14).
351. `leadgen` assinado: o CRM busca o lead na Graph com o token da página (no cabeçalho) e cria contato e negócio pelo caminho
     comum, com campos personalizados, UTMs e a campanha; aparece no histórico (R32.14, R8.4).
352. `leadgen` sem assinatura ou com assinatura errada é 401 e nada é buscado; página ou formulário sem integração, ou
     integração inativa, dá 200 sem fazer nada (R32.14).
353. O mesmo `leadgen_id` não se repete (webhook duplicado, webhook mais reconciliação); duas integrações no mesmo formulário
     recebem um lead cada e formulários diferentes não se misturam (R32.14).
354. A reconciliação traz o lead que o webhook perdeu, não olha para antes da integração, não repete e ignora a integração
     inativa (R32.14).
355. Token recusado no webhook ou na reconciliação: "precisa de atenção", um aviso ao Admin, e depois do novo login a
     reconciliação traz o lead que ficou para trás (R32.14, R32.9).
356. Permissão negada pela Meta (`leads_retrieval` / Leads Access): atenção com a orientação, que some sozinha quando a
     Meta libera (R32.14).
357. O endereço público da integração do Facebook recusa lead direto (401); só o roteador da Meta, com a assinatura do app,
     entrega leads (R32.14, R32.9).
358. O roteador continua tratando o Messenger e o desafio de verificação como antes (R14, R32.14).
359. Excluir a conexão: 409 enquanto há integração; depois, 204 com os tokens apagados e fora da lista (R32.14).
382. O desafio do webhook de páginas passa com o token da conexão do Facebook, sem nenhum canal Meta; token errado, vazio ou de conexão
     excluída é 403; o token fica cifrado e a conexão antiga ganha um na primeira leitura, uma vez, com auditoria (R32.14, R14, R10.3).

### Cenários de aceitação (Onda H, H2: Hotmart, Kiwify e Eduzz)

360. O catálogo traz Hotmart, Kiwify e Eduzz disponíveis, com autenticidade, passo a passo, modelo, eventos com nome
     amigável, modelos prontos e filtro por produto; a criação grava a tabela de eventos padrão (R32.15).
361. A configuração valida a ação, a etapa (do funil da integração e aberta), o motivo e os produtos, e só vale nas
     plataformas de curso; mudar o funil da integração limpa as etapas escolhidas na tabela de eventos (R32.15).
362. Hotmart: compra aprovada vira ganho com valor, produto, origem e etiqueta; o histórico traz o evento (R32.15).
363. Hotmart: carrinho abandonado e boleto abrem o negócio na etapa inicial (ou na escolhida) e a compra aprovada o ganha,
     sem duplicar (R32.15).
364. Hotmart: carrinho sem e-mail nem telefone é ignorado; a compra sem contato é erro (R32.15).
365. Hotmart: reembolso e chargeback etiquetam e perdem o negócio da mesma transação, com motivo e sem mexer no valor;
     sem comprador ou negócio conhecido, nada é criado (R32.15, R5.5).
366. Hotmart: a tabela personalizada manda (ignorar, só etiquetar, evento fora da tabela, evento acrescentado); assinatura
     cancelada etiqueta (R32.15).
367. Hotmart: o hottok confere (igual, diferente, ausente); o recusado fica no histórico como erro e nada é processado
     (R32.15, R32.9).
368. Kiwify: `signature` na query (HMAC-SHA1 hex do corpo bruto); a do enviador confere; inválida, ausente, de outro token
     e com corpo alterado dão 401 (R32.15).
369. Kiwify: aprovada ganha com o valor em reais; Pix, boleto, recusada e carrinho abrem; reembolso perde; chargeback depois
     disso é ignorado; assinatura cancelada, atrasada e renovada etiquetam (R32.15).
370. Kiwify: as chaves minúsculas do objeto de venda da API também são lidas (R32.15).
371. Eduzz: `x-signature` em hexadecimal ou base64; inválida e ausente dão 401; o `originSecret` do corpo não vai ao
     histórico (R32.15).
372. Eduzz: o `ping` responde 2xx sem processar e fica no histórico como ignorado; com assinatura inválida é recusado
     (R32.15).
373. Eduzz: fatura aguardando abre, paga ganha, expirada e chargeback perdem; carrinho abre; contrato cancelado etiqueta;
     contrato sem comprador é ignorado (R32.15).
374. Filtro por produto, por id ou nome, nas três plataformas; fora do filtro é ignorado com o motivo; lista vazia deixa
     passar tudo (R32.15).
375. Idempotência: o mesmo evento de cada plataforma, reenviado, não cria outro negócio e aponta o recebimento original;
     sem `id`, vale a transação (ou `data.id`) mais o evento (R32.15).
376. Idempotência: um envio com erro pode ser reenviado e processar; três envios simultâneos do mesmo evento processam só
     um (R32.15).
377. Modo Criar cria um negócio por compra; modo Atualizar ignora o comprador desconhecido (R32.15, R32.3).
378. Typeform: o mesmo `event_id` reenviado não cria outro negócio; outro `event_id` segue o fluxo normal (R32.15, R32.10).
379. Saída do Clint: "entra na etapa X" dispara também quando o negócio é criado direto na etapa, uma vez só, pela API e por
     uma integração (R32.16).

### Cenários de aceitação (Onda H, H3: fechamento)

380. Integração excluída: o histórico (com e sem filtro por aplicativo), o detalhe, o reprocessar e o filtro por integração
     concordam em não mostrá-la, os recebimentos das outras seguem, e o corpo da excluída continua guardado até a retenção
     (R32.17, R8.6).
381. Matriz de acesso: as 49 rotas de Admin da Onda H (aplicativos, integrações, histórico, Facebook Lead Ads, saída e o
     identificador do usuário) dão 401 sem login e 403 a C-level, líderes e membros de qualquer área; o Admin passa da
     barreira; o endereço de recebimento, o retorno do login do Facebook e o webhook da Meta não pedem sessão (R32.13,
     R32.9, R32.14).

### Cenários de aceitação (Onda H, H4: login facilitado)

383. Configurações traz os três apps sempre; o Admin cadastra com o par conferido na Graph (par errado dá 422 e não grava); o
     segredo nunca volta e a auditoria só leva os campos (R32.22, R10.3).
384. Trocar só o segredo do app leva o novo às conexões do Facebook e aos canais marcados, na mesma gravação; o que tem
     app próprio fica como está (R32.22, R32.24).
385. Trocar o ID de um app em uso: 409 com o que está em uso; com `confirmarTroca`, conexões, canais e integrações ficam
     "precisa de atenção", com um aviso aos Admins (R32.22).
386. Remover o app: 409 enquanto há conexão ou canal usando; sem uso, 204 e some; remover de novo é 404 (R32.22).
387. O desafio GET do webhook de páginas passa com o token de verificação do app da Meta e dá 403 com outro ou depois de
     removê-lo (R32.22, R14).
388. O login do Facebook e o token de página sem `appId` usam o app das Configurações (cópia + marca); sem o app, 422
     claro; os campos antigos seguem aceitos (R32.24).
389. Os canais Messenger e Instagram são criados sem `appId` e `appSecret` com o app cadastrado; "outro app" exige o par
     e tira a marca; sem o app, 422 (R32.24).
390. Facebook em janela: `display=popup` e retorno em `/retorno-login`; em página, como antes; cancelamento, `state`
     usado e adulterado voltam pelo mesmo caminho, sem redirecionamento aberto (R32.23, R32.14).
391. "Entrar com o Typeform": 422 sem o app; diálogo com os escopos e o `state`; retorno em janela e em página com a conta;
     tokens cifrados e fora das respostas e da auditoria (R32.25, R32.23).
392. O `state` é de uso único, vence em 10 minutos, vale só para o Admin que iniciou e não passa adulterado nem de outro
     domínio; cancelar volta como cancelado e `code` recusado volta com a mensagem (R32.25, R32.23).
393. O token vencido é renovado antes do uso e o refresh novo substitui o antigo; um 401 renova e tenta uma vez; renovação
     recusada deixa conexão e integração "precisa de atenção" (um aviso) e entrar de novo resolve (R32.25).
394. Integração Typeform com conexão: lista formulários e campos, registra e remove o webhook com o token da conexão; token
     e conexão juntos são erro; excluir a conexão usada é 409 (R32.25).
395. "Entrar com o RD Station": diálogo em `/auth/dialog`, troca em JSON, conta devolvida, retorno em janela e em página;
     excluir revoga no RD (R32.26, R32.23).
396. Integração do RD com conexão: cria o webhook no RD ao ativar e guarda só o id; recria ao mudar gatilho, chave ou
     endereço; remove ao desativar e ao excluir (404 vale) (R32.26).
397. "Buscar campos" lê os campos de contato do RD; o corpo do webhook criado pela API (`contact`, `cf_*`, `company`) vira
     contato e negócio (R32.26).
398. O RD recusa criar o webhook (testa o endereço antes): o erro explica e fica em `webhookErro`, sem marcar a conexão;
     sincronizar de novo cria; renovação recusada marca conexão e integração (R32.26).
399. Matriz de acesso: as rotas novas dão 401 sem login e 403 a todo papel que não é Admin; o retorno público de conexões
     não pede sessão nem `Origin` (R32.22–R32.26, R2.9).
400. Sincronizar o RD é uma de cada vez e adota o que o RD já tem: duas sincronizações juntas e uma criação de resposta
     perdida deixam um só webhook no RD; o de outro endereço não é tocado (R32.26).
401. Excluir a integração com o RD ou o Typeform fora do ar deixa a remoção pendente: a conexão não sai (409) até o CRM
     remover o webhook (nova tentativa) ou o Admin descartar a pendência (R32.25, R32.26).
402. A renovação do token que termina depois de a conexão mudar (troca do ID do app) não a sobrescreve (R32.22, R32.25).
403. Duas chamadas ao mesmo tempo com o token vencido renovam uma só vez e as duas dão certo (R32.25).
404. Filtro da planilha: validação das regras (400), prévia só com as linhas que passam, "nenhuma linha passa" é 422 e as filtradas não viram linha da importação (R16.11).
405. Retomar uma importação com filtro não conta as filtradas duas vezes nem pula linhas (R16.11, R16.7).
406. Negócio para todos: cartão validado (404 funil inexistente ou que não vê, 422/400), funil e etapa devolvidos com nome, um negócio por contato com origem `IMPORTACAO` (R16.12).
407. Funil e etapa por coluna pelo nome sem acento nem caixa, padrões e aviso de funil inexistente sem perder o contato (R16.12).
408. Reconversão (R5.6) conta em `negociosReconvertidos`; duplicado com IGNORAR não ganha negócio (R16.12).
409. Responsável por coluna (e-mail ou nome) no contato novo e no negócio; coluna inválida ou fora do alcance cai na estratégia com aviso; contato existente não troca de responsável (R16.12).
410. Planilha sem cabeçalho (Coluna 1…N) e DDI padrão (R16.13).
411. Quem não vê o funil recebe 404 ao definir o cartão (como se o funil não existisse); por coluna, o contato entra sem negócio e com o aviso de funil não encontrado (R16.12, R5.9).
412. Uma notificação por responsável ao concluir; se o negócio falha, contato, negócio e linha são desfeitos juntos (R16.12).
413. Campos com grupo e modelo de mapeamento com filtro, negócio e DDI (colunas inexistentes descartadas) (R16.3, R16.13).
414. Exportação do Clint: formato detectado, conferência de funis, tradução de funil e etapa, ganho e perdido já fechados com datas e motivo (sem passagem para o CS) e `criadoEm` respeitado (R16.14–R16.16).
415. Reimportar o mesmo ID de negócio não duplica: pular, completar e trocar (com movimentação); a reconversão passa a guardar o ID (R16.14).
416. Status desconhecido entra aberto com aviso, data inválida ou futura é ignorada com aviso e o modelo guarda as traduções (R16.14, R16.16).

## 45. Indicadores configuráveis (R33)

Onda T (T3). Painéis de indicadores que Admin, C-level e líderes montam a partir de um catálogo fixo, em `/bi/indicadores`. Reaproveita do BI (§27, R20) os recortes de visibilidade, a validação de filtros, o cache e a exportação. Código em `src/indicadores/`.

- **R33.1** **Catálogo** (`GET /indicadores/catalogo`, constante na API): cada indicador tem chave, nome, descrição, grupo (Leads, Reuniões, Vendas, Ligações e mensagens, Atividades), unidade (`NUMERO`, `PERCENTUAL`, `MOEDA`, `DURACAO` — duração sempre em **segundos**), parâmetros, dimensões de barras e visualizações aceitas. Definições:
  - *Leads* — `leads_recebidos` (negócios criados no período); `leads_atendidos` (dos criados no período, os com primeira interação, R6.7); `taxa_atendimento` (atendidos ÷ recebidos); `tempo_ate_atendimento` (média ou mediana, parâmetro `estatistica`, de primeira interação − criação, **pela data da interação** no período); `leads_sem_atendimento` (abertos sem primeira interação, **agora**).
  - *Reuniões* — pelo **início** no período, sem as canceladas: `reunioes_agendadas`, `reunioes_realizadas` (`COMPARECEU`), `reunioes_no_show` (`NAO_COMPARECEU`), `reunioes_remarcadas` (`REMARCADA`), `reunioes_sem_resultado` (sem resultado e que já começaram); `taxa_comparecimento` = COMPARECEU ÷ (COMPARECEU + NAO_COMPARECEU) e `taxa_no_show` = NAO_COMPARECEU ÷ (COMPARECEU + NAO_COMPARECEU). Remarcada e sem resultado ficam fora das taxas. A reunião nova criada pela remarcação conta como agendada (R6.6).
  - *Vendas* — `negocios_ganhos` e `valor_ganho` (pela data do ganho), `ticket_medio` (valor ganho ÷ ganhos), `negocios_perdidos` (pela data da perda), `perdas_por_motivo` (barras por motivo), `taxa_conversao` = ganhos ÷ (ganhos + perdidos) fechados no período, `taxa_conversao_coorte` (dos criados no período, quantos já foram ganhos), `conversao_entre_etapas` (parâmetros etapa de origem e de destino: dos negócios que **entraram na origem no período**, quantos chegaram ao destino depois, pelo histórico de movimentação; como funil, dos que **entraram no funil no período**, quantos "chegaram à etapa N" — alcançaram a etapa N **ou qualquer etapa de ordem maior** (quem pulou etapas conta nas anteriores, então a conversão entre etapas nunca passa de 100%) —; a etapa de perda não entra na sequência nem conta como ter avançado), `ciclo_medio` (criação → ganho, dos ganhos do período), `negocios_abertos` e `valor_em_aberto` (agora).
  - *Ligações* — a tabela de ligações, **sem filtrar por provedor** (WhatsApp hoje; o 3C+ entra na mesma tabela, R34): `ligacoes_feitas` (direção `FEITA` **por pessoas** — `atendente_id` preenchido; o discador sem atendente não entra, nem no ranking como "Sem responsável" —, pela data de início), `ligacoes_atendidas` (feitas com atendimento), `taxa_atendimento_ligacoes` (atendidas ÷ feitas), `duracao_media_ligacao` e `tempo_falado` (ligações atendidas; parâmetro `direcao`: `TODAS`, `FEITA` ou `RECEBIDA`).
  - *Mensagens* (no grupo "Ligações e mensagens") — `mensagens_enviadas`: mensagens de **saída escritas por uma pessoa** (`autor_tipo = USUARIO` com autor), já enviadas (`ENVIADA`, `ENTREGUE` ou `LIDA`; pendente e falha não contam), em qualquer canal (WhatsApp, WhatsApp oficial, Instagram, Messenger, e-mail, chat do site), pela **data de envio** no fuso de São Paulo. Não entram robô, chatbot, automação, SDR com IA, sistema, notas internas, mensagens de entrada nem disparos em massa (campanhas). Visualizações: `NUMERO` (com comparação), `SERIE`, `RANKING` (por autor) e `BARRAS` por **canal** (`CANAL`). **Visibilidade** como as conversas do BI (R12.2, R20.2): a diretoria vê tudo, o líder as conversas da área e as próprias, e o membro **só as mensagens que ele mesmo enviou** em conversas que ele vê. Filtros: período, pessoas (o autor), equipe e setor (o do autor); funil, etapa, origem e UTM valem pelo **negócio ligado à conversa** (conversa sem negócio fica de fora quando há um desses filtros) e etiquetas pelo contato da conversa. Sem lista de clique (R20.8).
  - *Atividades* — `atividades_concluidas` (pela data de conclusão, sem notas; parâmetro `tipo` opcional) e `atividades_atrasadas` (pendentes com prazo vencido, agora, sem notas, **com a mesma regra da aba "Atrasadas" da agenda** — R6.3, a reunião pelo fim —, para o número bater com a lista que o clique abre; as reuniões passadas sem resultado também têm o indicador próprio `reunioes_sem_resultado`).
  - Taxa ou média sem base (divisão por zero, nenhuma amostra) vale **nulo**, nunca zero. Contagens e somas vazias valem zero.
- **R33.2** **Visualizações:** `NUMERO` (valor, período anterior de mesma duração, variação e meta; indicadores "de agora" não têm comparação, R20.4), `SERIE` (por dia, semana — de segunda a domingo — ou mês, no fuso de São Paulo, sem buracos: balde vazio é 0 nas contagens e nulo nas médias e taxas), `RANKING` (por pessoa: responsável do negócio ou da atividade, atendente da ligação, autor da mensagem; até 50 linhas; ordem do melhor ao pior segundo o indicador), `POR_ETAPA` (etapas de um funil, na ordem, inclusive as vazias), `BARRAS` (por motivo, origem, UTM source, funil, tipo, resultado, direção, como terminou a ligação ou canal da mensagem, conforme o indicador) e `FUNIL`. Cada indicador declara as que aceita; widget com visualização que o indicador não aceita é recusado (400). `POR_ETAPA` e `FUNIL` usam o funil do parâmetro, o único funil do filtro ou o funil-base do Comercial.
- **R33.3** **Filtros** (do painel, com sobrescrita por widget, chave a chave; o que o usuário escolhe no topo vale sobre o padrão do painel e é vencido pelo do widget): `periodo` (`HOJE`, `ULTIMOS_7_DIAS`, `ULTIMOS_30_DIAS` — padrão —, `MES_ATUAL`, `MES_ANTERIOR`, `TRIMESTRE`, `ANO` ou `PERSONALIZADO` com `de` e `ate`, até 366 dias; os predefinidos seguem o dia de São Paulo e os "até agora" terminam no fim de hoje), `comparar`, `funilIds`, `etapaIds`, `setor`, `equipeId`, `pessoaIds`, `origens`, `utmSource`, `utmCampaign` e `etiquetas` (do contato). Em atividades e ligações, funil, etapa, origem e UTM valem pelo negócio ligado (da atividade, ou do contato da ligação); `setor` vale pelo setor do funil (negócios) ou da pessoa responsável (atividades e ligações). **Filtro fora do alcance é recusado como no BI (R20.3):** funil ou etapa de outro setor ou que a pessoa não vê, e pessoa de outro setor, dão 404; setor ou equipe de outro setor, 403; período maior que 366 dias ou invertido, 400. O filtro escolhido no topo recusa a chamada inteira; um filtro do painel ou do widget que a pessoa não alcança derruba só os widgets afetados (R33.7). Ao salvar, o painel é conferido contra o alcance de **quem salva**.
- **R33.4** **Visibilidade:** cada número é calculado **para quem vê**, com os mesmos recortes de SQL do BI (R20.2, `bi/escopo-bi.ts`): negócios como no kanban (R5.9), atividades como na lista (R6.4), ligações como no histórico (R12/R29.8): membro só o que é dele (e os sem responsável nos funis `SETOR` do setor), líder a área, diretoria tudo. Acessos extras a funis (R5.11) não ampliam. **Compartilhar um painel não amplia dados**: quem abre calcula com o próprio recorte, então o mesmo painel mostra números diferentes para membro, líder e diretoria. Cache de 30 s por pessoa, painel (e sua última alteração), indicadores avulsos e filtros (no máximo 300 entradas); `Cache-Control: no-cache` recalcula (R20.6).
- **R33.5** **Metas:** em widgets `NUMERO` (meta `geral`) e `RANKING` (`porPessoa` e/ou `geral`), na unidade do indicador (duração em segundos). A resposta traz `{alvo, progresso (% do alvo), atingida}`; no ranking, a meta de cada pessoa. Em indicadores em que menos é melhor (tempo até o atendimento, perdidos, no-show, atrasadas) a meta é um teto: atingida quando o valor não passa do alvo. Meta em outra visualização ou negativa é recusada (400).
- **R33.6** **Painéis:** `{id, nome, descricao, dono, filtrosPadrao, widgets[{id, indicador, parametros, visualizacao, titulo?, filtros?, meta?, largura 1–3, ordem}], compartilhamento {setores[], pessoas[], papeis[]}}`; até 40 widgets e 100 painéis por dono. **Criam, editam, duplicam e excluem:** Admin, C-level e líderes (o líder edita e exclui só os seus; Admin e C-level todos). O líder compartilha **só com o próprio setor e com pessoas do próprio setor, nunca por papel** (403); Admin e C-level com qualquer setor, pessoa ou papel. **Veem:** o dono, os compartilhados (por setor, pessoa ou papel) e Admin e C-level todos; painel que a pessoa não vê é 404. Quem só vê o painel não recebe a lista de com quem ele foi compartilhado. Duplicar cria uma cópia do próprio usuário, sem compartilhamento, com novos ids de widget. A exclusão é lógica. O **modelo pronto "Time comercial"** (`POST /indicadores/paineis` com `modelo: "time_comercial"`) traz leads recebidos, atendidos, taxa de atendimento e tempo até o atendimento, reuniões agendadas e realizadas, no-show, taxas de comparecimento e de no-show, conversão, ganhos e valor ganho, leads por dia, rankings de ganhos, leads, ligações e mensagens por vendedor, leads por etapa (negócios abertos por etapa), ligações feitas e atendidas, duração média e mensagens enviadas (o painel vale para os novos; os já criados não mudam). Auditoria: `indicadores.painel_criado`, `indicadores.painel_atualizado`, `indicadores.painel_compartilhado` (antes e depois), `indicadores.painel_duplicado`, `indicadores.painel_excluido`.
- **R33.7** **Rotas** (`/api/v1/indicadores`): `GET /catalogo`; `GET|POST /paineis`, `GET|PATCH|DELETE /paineis/:id`, `POST /paineis/:id/duplicar`; `POST /calcular` `{painelId?, widgets?, filtros?}` → `{painelId, geradoEm, periodo, anterior, filtros, widgets[]}`. Cada widget volta com `ok`; **o erro de um não derruba os outros** (`ok: false` com `erro.mensagem` e `erro.status`). Indicadores avulsos (`widgets` no corpo, a prévia do editor) só para quem monta painéis (403 para os demais, que calculam pelo `painelId`). `POST /exportar` `{painelId?, widgets?, filtros?, formato: xlsx|csv, widgetId?}`: XLSX com o resumo, uma aba por indicador que não é um número só e a aba "Período"; CSV (`;`, BOM, sem fórmulas) com o resumo ou, com `widgetId`, a tabela daquele indicador; sempre recalcula, com os números de quem exporta; auditada (`indicadores.exportado`).
- **R33.8** **Tela** (`/bi/indicadores`, aba "Indicadores" do BI): lista de painéis (meus e compartilhados comigo), visualização em grade responsiva (gráficos echarts do BI), editor (catálogo agrupado com busca, visualização, parâmetros, filtros, meta, largura; reordenar por arrastar e por teclado), compartilhamento, filtros do painel no topo e exportação. **Cliques (R20.8):** número ou linha abre a lista que o sustenta quando ela representa o número — negócios abertos e leads sem atendimento levam ao quadro, linha de etapa leva ao quadro naquela etapa, reuniões e atrasadas levam às atividades filtradas; o resto não é clicável. Estados: carregando, vazio, erro por widget, sem acesso e reconectando; 390 px sem rolagem lateral.

### Matriz de acesso — Indicadores

| Ação | Admin | C-level | Líder | Membro |
| --- | --- | --- | --- | --- |
| Ver o catálogo e os painéis compartilhados com ele | sim (todos os painéis) | sim (todos) | sim | sim |
| Criar, duplicar painel e usar modelo | sim | sim | sim | 403 |
| Editar e excluir | todos | todos | só os seus | 403 |
| Compartilhar | qualquer setor, pessoa ou papel | idem | só o próprio setor e pessoas dele | — |
| Calcular indicadores avulsos (prévia) | sim | sim | sim | 403 |
| Exportar | sim | sim | sim | sim (do painel que vê) |

### Cenários de aceitação (Onda T, T3: indicadores)

1. Cada grupo do catálogo calcula com dados controlados: leads, reuniões, vendas, ligações e atividades (R33.1).
2. Número com período anterior e variação; série sem buracos; ranking, por etapa, barras e funil (R33.2).
3. Membro, líder e diretoria veem números diferentes para o mesmo painel; o número do membro bate com a lista de negócios ou de atividades dele (R33.4, R20.2).
4. Compartilhar por pessoa, setor e papel; quem vê não edita; o líder só compartilha com o próprio setor (R33.6).
5. O modelo "Time comercial" cria o painel com um clique e tudo é auditado (R33.6).
6. Meta em número e ranking, com progresso e meta atingida (R33.5).
7. Filtro fora do alcance (funil, pessoa, setor ou equipe de outro setor) e período maior que 366 dias são recusados (R33.3).
8. Um widget com erro não derruba os outros; o cache de 30 s respeita o `no-cache` (R33.7, R20.6).
9. Exportação CSV e XLSX com os números de quem exporta e auditoria (R33.7).

## 46. Ligações pelo 3C+ (R34)

Integração com o discador 3C+ da empresa (Onda T, T4): o vendedor entra no 3C+ pelo CRM e liga clicando no telefone;
chamadas, gravações e qualificações voltam para o contato e o negócio; leads do funil vão para campanhas do discador;
a ligação recebida avisa o vendedor. Referência da pesquisa: `referencias/3cplus.md`. Código: `src/tresc-plus/`.
**Construído contra um 3C+ simulado** (serviço de apoio dos agentes); o formato real dos eventos e algumas rotas só se
confirmam com a conta real (lista no fim desta seção). Eventos de tempo real e rotas estão no Swagger (tag "3C+").

- **R34.1 Conexão da empresa** (só Admin; `GET|PATCH /tresc-plus/conexao`, `POST /tresc-plus/conexao/testar`). Uma
  conexão por empresa: URL da API (padrão `https://3c.plus/api/v1`), URL e caminho do socket (padrão: o host da API e
  `/socket.io`), formato do envelope dos eventos (`AUTO`, `EVENTO_DADOS` ou `OBJETO`), **token do gestor** e **campanha
  padrão** do modo manual. O token é cifrado (AES-256-GCM, R10.3) e **nunca volta inteiro**: a resposta traz só
  `••••` + os 4 últimos caracteres; a auditoria registra se o token mudou, nunca o valor. Ativar exige o token; limpar o
  token desativa. "Testar conexão" faz `GET /me` com o token do gestor e responde, em português, se funcionou (avisa se o
  token não é de gestor) e guarda o resultado. Alterar a conexão reinicia o ouvinte de eventos.
  **Hosts permitidos (anti-SSRF e anti-captura de credenciais):** `urlApi` e `urlSocket` só aceitam o 3C+ (`3c.plus` e
  subdomínios) e `3c.fluxoti.com` (e subdomínios); outros hosts entram pela variável `TRESC_PLUS_HOSTS_PERMITIDOS` (lista
  separada por vírgula; `*.dominio` libera os subdomínios; é decisão de quem instala, não do Admin do CRM). Fora do
  desenvolvimento, os hosts padrão exigem `https`/`wss`; nunca IP literal (privado, loopback, link-local ou público) nem
  usuário/senha na URL, salvo host que o operador liste explicitamente (aí vale como ele escreveu, inclusive IP e `http`,
  para o 3C+ simulado). Recusado: 400 no campo. A conferência roda também **antes de cada uso** do endereço guardado
  (testar, vincular, chamadas do agente, ouvinte do socket): um endereço fora da lista nunca recebe o token do gestor
  nem a senha do vendedor (422 `endereco_nao_permitido`). **Trocar o host** da API ou do socket exige informar o token do
  gestor de novo (o token guardado é apagado e a integração é desativada, a menos que o mesmo `PATCH` já traga o novo
  token) e **desfaz os vínculos de todos os vendedores** (eles conectam de novo), cada um com auditoria
  (`tresc-plus.vinculo-removido`, motivo `endereco_trocado`).
  `GET /tresc-plus/campanhas` e `GET /tresc-plus/campanhas/:id/listas` (Admin, C-level e líder) usam o token do gestor.
- **R34.2 Vínculo do vendedor** (`GET|POST|DELETE /tresc-plus/vinculo`; Admin: `GET /tresc-plus/vinculos`,
  `DELETE /tresc-plus/vinculos/:usuarioId`). `POST` recebe e-mail ou ramal e a senha do 3C+, chama `POST /authenticate`
  **uma única vez** e guarda só o `api_token` (cifrado), o ramal e o id do usuário no 3C+; **a senha nunca é guardada,
  registrada em log nem auditada**. Exige a integração ativa. Um usuário do 3C+ só pode estar ligado a uma pessoa do CRM
  (409); refazer o próprio vínculo é permitido. Desconectar (o próprio, ou o Admin desvincula) sai da campanha no 3C+ por
  melhor esforço. Sem vínculo, as rotas do agente respondem 422 pedindo "Conectar ao 3C+". O índice único em `tresc_usuario_id` decide as corridas (violação = 409). A ligação é atribuída ao vendedor só pelo **id do agente** no 3C+ (nunca pelo nome); sem id, fica sem atendente.
- **R34.3 Registro das ligações.** Na mesma tabela e no mesmo histórico das ligações do WhatsApp (R29/R30), com
  `provedor` (`WHATSAPP` ou `TRESC_PLUS`), `idExterno` (id da chamada, único por provedor), `negocioId`, campanha,
  modo da chamada (`manual`, `dialer`, `receptive`), tempo falado e **qualificação** (id, nome, observação, conversão).
  A ligação do 3C+ não tem canal (`canal: null`). Ela entra no **contato** (telefone normalizado, com e sem o nono dígito)
  e no **negócio**: pelo `identifier` do discador (id do negócio ou do contato) ou, sem ele, o negócio aberto mais recente
  do contato. Aparece no histórico (`GET /ligacoes`, `GET /ligacoes/:id`, com gravação e transcrição), na linha do tempo do
  contato e do negócio e nos indicadores (T3), com a **visibilidade do R29** (atendente, responsável do contato e líder dele,
  diretoria). O fim da ligação cria a atividade `LIGACAO` concluída do vendedor (com a qualificação na descrição), audita
  (`ligacao.<estado>`) e publica `ligacao.encerrada` (automações e webhooks de saída, com `provedor` e `canalId: null`).
  **Primeira interação (R6.7):** a ligação com atendente chama `registrarPrimeiraInteracao` **só quando conecta ao agente**
  (EM_ANDAMENTO) ou, no histórico, quando houve fala — discar, não atendida e falha não contam (o discador e o manual
  seguem a mesma regra). A regra "uma ligação ativa por atendente" continua só para o WhatsApp.
  **Visibilidade de negócio (R5.9):** o negócio de uma ligação escolhido pelo telefone (receptivo, `ligar` sem negócio)
  é só entre os que o vendedor vê (sem atendente, o mais recente); o aviso `tresc.recebida` lista só esses; `negocioId`
  de funil que quem recebe não vê sai como nulo no DTO, na linha do tempo e na carga `tresc.ligacao`; `ligar` com
  `negocioId` invisível é 404. **Corrida `ligar` × `call-was-created`:** se a ligação já existe quando o CRM registra o
  `dial`, o contato e o negócio escolhidos no CRM prevalecem sobre os inferidos pelo telefone (inclusive na atividade já
  criada). **Anotação** (`PATCH /ligacoes/:id`) de ligação do 3C+ usa o texto da atividade do 3C+ e a inclui. O histórico
  que corrige uma recebida PERDIDA para ENCERRADA cria a atividade `LIGACAO` que faltou (sem republicar `ligacao.encerrada`).
- **R34.4 Ouvinte de eventos.** Um `socket.io-client` por empresa (o token do gestor vai em `?token=`; não vai a log),
  ligado ao subir a API (`TRESC_PLUS_OUVINTE`, padrão junto de `PROCESSAR_FILAS`). **Reconexão com backoff** exponencial
  de 1 s a 60 s com variação de ±25%; o estado (`conectado`, `reconectando`, `erro`) fica em `GET /tresc-plus/conexao`.
  Os eventos são aplicados **em série e deduplicados** por chamada + evento (tabela `tresc_plus_eventos`, limpa após 7 dias).
  Mapeamento: `call-was-created` → CHAMANDO (feita) ou TOCANDO (recebida); `call-was-answered` → TOCANDO (o cliente
  atendeu, conectando); `call-was-connected` → EM_ANDAMENTO; `call-was-ended`/`finished` → ENCERRADA se chegou a conectar,
  senão SEM_RESPOSTA (feita) ou PERDIDA (recebida); `call-was-abandoned*` → PERDIDA; `call-was-not-answered` → SEM_RESPOSTA;
  `call-was-failed` → FALHOU. Estados só avançam e o terminal nunca muda. Eventos de agente (`agent-*`) atualizam o estado
  do vendedor (`ocioso`, `manual`, `em_ligacao`, `pos_atendimento`, `pausa`, `desconectado`). O vendedor é avisado pelo tempo
  real do CRM: `tresc.agente`, `tresc.ligacao`, `tresc.recebida` e `tresc.qualificar` (sala `usuario:<id>`).
  **`call-history-was-created`** completa a ligação (tempo falado, qualificação, causa do fim; corrige para ENCERRADA quem
  teve fala) e, havendo gravação, enfileira o download: `GET /calls/{id}/recording` com o token do gestor → arquivo de
  ligação (contexto `LIGACAO`) → a **transcrição e o resumo do R30 valem também** (a gravação do 3C+ entra como o áudio original).
  **Reconciliação:** job pg-boss a cada `TRESC_PLUS_RECONCILIACAO_MIN` minutos (padrão 10) e `POST /tresc-plus/reconciliar`
  (Admin): lê `GET /calls` (janela desde a última reconciliação, com 15 min de folga, ou 6 h) e aplica cada registro pelo mesmo
  caminho do histórico; fecha as ligações sem fim há mais de 3 h (ENCERRADA se falou; senão SEM_RESPOSTA/PERDIDA), com a mesma trava (`tresc:<chamada>` + `FOR UPDATE`) dos eventos e **duração zero** (sem histórico não há duração real).
- **R34.5 Agente e ligação** (token do próprio vendedor; erros do 3C+ viram mensagens claras em português e **nunca 401**,
  que deslogaria a pessoa do CRM: token recusado, sem permissão, agente não ocioso, sem campanha, limite de requisições,
  3C+ indisponível). `GET /tresc-plus/agente[?atualizar=true]` (estado, campanha, modo, pausa, ligação em curso ou a
  qualificar), `GET /tresc-plus/agente/campanhas`, `POST /tresc-plus/agente/entrar {campanhaId?, modo?}` (padrão: campanha
  padrão, modo `manual`), `POST /tresc-plus/agente/sair`, `GET /tresc-plus/agente/pausas`, `POST|DELETE /tresc-plus/agente/pausa`.
  `POST /tresc-plus/ligacoes {contatoId?, negocioId?, telefone?}` **liga**: entra na campanha padrão e no modo manual se
  preciso, disca o número nacional (sem o 55) e registra a ligação; `POST /tresc-plus/ligacoes/:id/desligar`;
  `GET /tresc-plus/ligacoes/:id/qualificacoes` (ou `GET /tresc-plus/qualificacoes?campanhaId=`) e
  `POST /tresc-plus/ligacoes/:id/qualificar {qualificacaoId, observacao?, agendarPara?, telefoneDoAgendamento?}` (só quem
  ligou; agendar só em qualificação que permite; a data vai no horário de Brasília).
- **R34.6 Discador.** `POST /tresc-plus/discador/enviar {campanhaId, listaId | nomeLista, negocioIds?, contatoIds?}` (Admin,
  C-level e líder; até 500): monta o `mailing.json` (`phone` nacional, `identifier` = id do negócio/contato, `data` com nome,
  empresa, funil, etapa, negócio e e-mail), cria a lista se pedido e usa o token do gestor. O **relatório** traz enviados,
  importados e filtrados com o motivo em português (DND, ligado recentemente, bloqueio, sem telefone válido, negócio sem
  acesso) e fica em `tresc_plus_envios`. **Ação em massa `DISCADOR`** em `POST /negocios/em-massa` (R5.16), `dados: {campanhaId,
  listaId | nomeLista}`: mesma permissão (403 para os demais); `sucesso` = importados, `falhas` = negócios que não entraram
  (422 `R34`) e `discador` com o relatório. **Marketing (R4.6):** contato com `optOutMarketing` não é enviado: entra em
  `filtrados` com o motivo "Pediu para não receber contato de marketing (R4.6)". **Visibilidade (R5.9):** negócio que a
  pessoa não vê, ou excluído, é "Negócio não encontrado." (na ação em massa: falha 404, sem título nem o motivo real).
- **R34.7 Receptivo.** Ligação recebida (modo `receptive`) casa o número com o contato: o vendedor que atende recebe
  `tresc.recebida` com o contato, a empresa e os negócios abertos (a tela abre a ficha) e a ligação é registrada como RECEBIDA.
  Número desconhecido: `tresc.recebida` com `contato: null` e `novoContato: true` ("novo contato"); **a ligação sem contato não é
  gravada** e a perdida não gera "Retornar ligação".
- **R34.8 Tela:** na T4b (agente na barra superior, "Ligar pelo 3C+", barra da ligação, qualificação, aviso de recebida,
  player no histórico, envio ao discador).
- **R34.9 3C+ simulado:** no serviço de apoio dos agentes (`apoio:8097`, `127.0.0.1:3297`), com as rotas e os eventos desta
  seção e gatilhos para ligação recebida e atendida/encerrada (ver `ambiente-dev.md`); nos testes e2e, um falso dentro do
  teste (HTTP + socket.io). Nunca tokens reais.

### Matriz de acesso — 3C+

| Ação | Admin | C-level | Líder | Membro |
| --- | --- | --- | --- | --- |
| Configurar a conexão, testar, reconciliar, ver e desvincular vendedores | sim | 403 | 403 | 403 |
| Conectar o próprio usuário, entrar/sair da campanha, pausas, ligar, desligar, qualificar | sim | sim | sim | sim |
| Listar campanhas e listas da empresa, enviar ao discador (inclusive em massa) | sim | sim | sim | 403 |
| Ver a ligação (histórico, linha do tempo, gravação) | todas | todas | área e equipe (R29) | as dele (R29) |

### Lacunas que só a conta real resolve (teste do usuário)

1. **Socket:** domínio/URL e caminho do socket atuais e o **formato do envelope** (`{event,data}` ou o objeto com `type`);
   campos de `User` e dos payloads de chamada e agente (`call.agent`, `campaign`, `phone`/`number`). Hoje: URL, caminho e
   envelope configuráveis; leitura tolerante dos campos.
2. Se o agente recebe só os eventos dele e se existe evento de "qualificada" (o CRM usa `call-history-was-created`).
3. **Como listar as qualificações da campanha** (não há rota de catálogo evidente): o CRM lê `GET /campaigns/{id}`
   (`qualifications`/`qualification_list`) e, se vierem só ids, tenta `GET /qualifications`. Efeito de não qualificar (ACW).
4. Limites de requisição, retenção das gravações e autenticação do download (o CRM usa Bearer do gestor em
   `GET /calls/{id}/recording`).
5. Webhook de eventos (inexistente?) e assinatura: o tempo real é só por socket.
6. **DDI 55 na discagem** (o CRM envia o número nacional, também no mailing); `click2call` exige gestor (o CRM usa o fluxo
   manual com o token do agente). Se `POST /agent/login` com `mode=manual` já entra no modo manual ou exige `manual_call/enter`
   (o CRM chama os dois, tolerando "já está").
7. Áudio no CRM por SIP/WSS (não documentado): o vendedor mantém o webphone do 3C+ aberto e o CRM só comanda.
8. **Campo que distingue a ligação recebida** (`mode`, `type` ou `direction` com `receptive`, `inbound`, `incoming`…) e quando
   o agente aparece no evento (na fila, o agente pode só vir no `connected`).
9. Fuso do `call_date` (assumido Brasília) e formato de `speaking_time` (segundos ou `mm:ss`); se `agent` do histórico é
   objeto, id ou nome; se o `identifier` volta no registro do histórico e na chamada do discador.
10. Mudança de domínio de 2025 e artigos da central de ajuda não lidos na pesquisa.

### Cenários de aceitação (Onda T, T4: 3C+)

1. O Admin configura a conexão: o token fica cifrado e só os 4 últimos caracteres voltam; "Testar conexão" responde em português (R34.1).
2. O vendedor conecta o usuário: só o token cifrado, o ramal e o id ficam guardados, nunca a senha; desconectar e desvincular (R34.2).
3. O vendedor liga: entra na campanha e no modo manual, a ligação aparece no contato e no negócio e a primeira interação é gravada (R34.3, R34.5, R6.7).
4. Os eventos do 3C+ levam a ligação de chamando a encerrada, avisam o vendedor e geram a atividade; evento repetido não duplica (R34.4).
5. O vendedor lista as qualificações e qualifica com observação; o histórico completa duração, qualificação e baixa a gravação, que é transcrita (R34.4, R34.5, R30).
6. A reconciliação cobre eventos perdidos sem duplicar e fecha ligações presas (R34.4).
7. Erros do 3C+ (não ocioso, sem campanha, token inválido, indisponível) viram mensagens claras e nunca 401 (R34.5).
8. Líder envia negócios ao discador (pela tela ou em massa) e vê o relatório de importados e filtrados; membro recebe 403 (R34.6).
9. Ligação recebida avisa o vendedor com o contato e os negócios; número desconhecido avisa "novo contato" (R34.7).

## 47. Segurança do banco (R35)

Pedido em 11/11/2026 ("temos RLS?"), decidido em 12/11 (Onda U, fatia U1): a aplicação deixa
de falar com o banco como superusuário e a RLS do PostgreSQL vira a **segunda barreira** das
tabelas principais. A API continua sendo a primeira: ela aplica todas as regras (R1–R34); o
banco só impede que um erro da API (uma consulta sem filtro, um id trocado) leia ou altere o
que a pessoa não veria.

- **R35.1** **Papéis.** Dois papéis no PostgreSQL:
  - **dono** (`BANCO_USUARIO`, o superusuário do container): só as migrations e a manutenção,
    pela `DATABASE_URL_MIGRACAO`. Também cria e acerta o papel da aplicação na subida
    (`node dist/banco/preparar-banco.js`, rodado pelo `docker-entrypoint.sh` depois do
    `prisma migrate deploy`). A URL do dono e a senha do papel não chegam aos processos Node.
  - **aplicação** (`BANCO_APP_USUARIO`, padrão `crmbrl_app`, senha `BANCO_APP_SENHA`):
    `LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS NOREPLICATION`; só `SELECT`,
    `INSERT`, `UPDATE` e `DELETE` nas tabelas, uso das sequências e das funções, nada de DDL
    nem `TRUNCATE`; na **auditoria (`eventos_auditoria`) só `SELECT` e `INSERT`** (UPDATE e
    DELETE dão "permissão negada", além do gatilho da R3.3); nas migrations do Prisma, só
    leitura. Privilégios padrão cobrem as tabelas das migrations seguintes, e a preparação
    roda de novo a cada subida (idempotente). O esquema do pg-boss (`pgboss`) é do papel da
    aplicação (ele cria as filas e as partições); a aplicação não cria esquemas (a fila só o
    cria quando não existe, no modo compatível).
  - A senha vai ao banco já como verificador SCRAM-SHA-256 (o texto não chega ao servidor nem
    a log) e precisa ter 16+ caracteres só com letras, dígitos e `. _ ~ -` (vai na URL; use
    `openssl rand -hex 32`). Trocar a senha = trocar `BANCO_APP_SENHA` e subir de novo.
  - **Compatível:** sem `BANCO_APP_SENHA` (ou sem `DATABASE_URL_MIGRACAO`), tudo continua pela
    `DATABASE_URL` como antes. A API confere com que papel conectou: se ele for superusuário
    ou tiver `BYPASSRLS`, avisa no log da subida e na **Saúde do sistema** (alerta
    `banco_sem_papel_proprio`, aviso, sem e-mail). Voltar ao modo compatível é só tirar
    `BANCO_APP_SENHA` e subir de novo: o dono é superusuário e a RLS não o recorta.
  - **Senha de desenvolvimento (com a U4):** em produção (`NODE_ENV=production`), o dono com a
    senha `crmbrl` recusa a subida como a `DATABASE_URL` com ela: como o entrypoint não repassa a
    `DATABASE_URL_MIGRACAO` à API, quem confere é o `preparar-banco` (e a API, quando a recebe,
    fora do Docker). `PERMITIR_SEGREDOS_DE_DESENVOLVIMENTO=true` troca a recusa por aviso alto.
  - **Backup e restauração:** o `pg_dump` roda com o dono (superusuário: a RLS não o recorta) e
    sem papéis nem permissões (`--no-owner --no-privileges`); a restauração também. Na subida
    seguinte, o `preparar-banco` recria ou acerta o papel, as permissões e o dono do esquema do
    pg-boss no banco restaurado.
- **R35.2** **RLS** (`ENABLE` + `FORCE ROW LEVEL SECURITY`) em `negocios`, `contatos`,
  `empresas`, `atividades`, `conversas`, `mensagens`, `ligacoes` e `arquivos`. As políticas leem
  o contexto que a API põe em **cada consulta** (`crm.ator`: o id do usuário, `sistema` ou
  vazio; `crm.escrita`: a tabela de um INSERT/UPDATE/DELETE, só durante ele; `crm.escritos`: os
  ids que a transação corrente gravou):
  - **Sem contexto, o banco nega:** nenhuma linha volta e nada é gravado. O contexto vem do
    contexto assíncrono da requisição ou do job: usuário autenticado → ele; jobs da fila,
    eventos, automações, passagens, webhooks de entrada, rotas públicas (`@Publico`: chat do
    site, Meta, Facebook, login), tempo real (autorização de sala e reavaliação) e o gateway do
    WhatsApp → sistema; requisição sem login → nenhum.
  - **Ler** = visível para a pessoa; **alterar e excluir** = só linha visível (a linha antiga);
    **incluir** e a linha nova de uma alteração = o que a pessoa poderia gravar. Admin, C-level
    e sistema veem tudo (menos o chat interno dos outros).
  - | Tabela | Visível (ler, alterar, excluir) | Gravável (incluir, linha nova) |
    | --- | --- | --- |
    | negócios | funis que a pessoa vê (R5.9/R5.11, mesmo cálculo de `funisAcessiveis`): todos os negócios onde vê todos (`VER`, `GESTOR`, `CONFIGURAR`); só `MEMBRO`, os seus e os sem responsável | qualquer negócio de funil que ela vê |
    | contatos, empresas | todos (matriz §12) | todos |
    | atividades | R6.4: responsável, quem criou, o líder direto do responsável | qualquer (passar a atividade a outra pessoa é da regra) |
    | conversas | R12.5: as que estão com ela (se usa o Atendimento); o líder, as das filas do setor; o membro, as sem responsável das filas do setor | qualquer (transferir é da regra, R12.7) |
    | mensagens | as das conversas que ela vê | qualquer |
    | ligações | R29.8: atendeu, foi chamado, vê a conversa ou tem o contato no alcance (o seu ou da equipe) | qualquer |
    | arquivos | R11.4 por contexto: quem enviou; foto de perfil, mídia de campanha e relatório, todos; mídia de mensagem, quem vê a conversa (ou o anexo de resposta rápida, quem usa o Atendimento); gravação, quem vê a ligação (o áudio de aviso do canal, quem usa o Atendimento, R30.14); anexo do chat interno, só os membros do canal (nem o Admin); planilha de importação, Admin, C-level e quem importou; `OUTRO`, só o Admin | qualquer |
  - **Folga de escrita:** o PostgreSQL confere a linha nova de um UPDATE também pela política
    de leitura. Durante o INSERT/UPDATE/DELETE numa tabela protegida, a leitura **daquela tabela**
    aceita o que é gravável (as subconsultas em outras tabelas continuam estritas), e a linha que
    a transação acabou de gravar pode ser relida e alterada de novo até o fim dela (o Prisma relê o que grava e a API
    devolve a quem gravou) — assim o membro passa o próprio negócio a um colega, transfere a
    conversa ou passa a atividade adiante (e depois deixa de vê-los), sem que a RLS barre o fluxo;
    a linha antiga continua tendo de ser visível.
  - O que a regra mostra pela metade, ou que o sistema faz por conta própria depois de a API
    autorizar, roda explicitamente como sistema (`executarComoSistemaNoBanco`, sem trocar o
    ator da auditoria): a jornada do negócio (R5.7: existe um negócio de outro setor), a
    primeira interação nos negócios do contato (R6.7), a carga de cada atendente, a última foto
    da conversa transferida para fora do alcance, o motor do Atendimento (distribuir, avisar,
    contar para os outros), quem vê um negócio ou uma conversa quando a pergunta é sobre outra
    pessoa (tempo real, notificações).
  - O BI e os indicadores (R20.2, R33.4, inclusive "Mensagens enviadas") continuam com os recortes
    deles, mais estreitos que a RLS (acessos extras não ampliam o BI); a RLS só soma a garantia por
    baixo.
  - **Fora da RLS** (só a API protege, como antes): usuários, sessões, tentativas de login, 2FA
    (`desafios_dois_fatores`, `codigos_recuperacao`), configurações, funis, filas, canais, chat
    interno (a não ser os anexos, em `arquivos`), financeiro, automações e as demais tabelas. O
    login, o 2FA e o "esqueci a senha" rodam antes de haver usuário (rota pública ou job: sistema)
    e não tocam nas tabelas protegidas.
  - **Desempenho:** as funções (`rls.*`) são `STABLE`, com `search_path` fixo, em PL/pgSQL (o
    plano fica guardado na conexão), e as políticas as chamam dentro de `(SELECT …)` — calculadas
    uma vez por consulta (os funis que a pessoa vê, as filas do setor, a equipe), não por linha.
    Índices por `arquivo_id` nas tabelas que os arquivos consultam. O papel da aplicação roda com
    `jit = off`: as políticas encarecem a estimativa das agregações do BI e o JIT compilaria
    (~100 ms) consultas que rodam em dezenas de milissegundos. Medido (12/11, 50 mil negócios,
    200 mil mensagens): as listas e o quadro ganham de 0,5 a 2 ms; o BI de mensagens, ~2×.

### Cenários de aceitação (Onda U, U1: segurança do banco)

Em `test/seguranca-banco.e2e-spec.ts`; o resto da suíte de integração roda com a API conectada
como `crmbrl_app` e a RLS ligada (o `global-setup` cria o papel no banco de teste).

1. A API conecta como `crmbrl_app`, sem superusuário nem `BYPASSRLS`, e a Saúde não alerta.
2. A auditoria não aceita UPDATE nem DELETE pelo papel da aplicação (permissão negada), nem como sistema.
3. O papel da aplicação não muda a estrutura do banco (DDL negado).
4. Sem contexto, nenhuma tabela protegida devolve linhas nem aceita inclusão.
5. Uma consulta sem filtro no contexto de um membro devolve só o que ele vê, em cada tabela protegida.
6. Pelo id também não: o membro não lê, não altera e não exclui a linha que não vê.
7. O membro não cria negócio num funil que não vê.
8. Fluxos legítimos: o membro passa o próprio negócio a um colega, e o responsável passa a atividade
   a outra pessoa (e os dois deixam de vê-los).
9. Contextos diferentes no mesmo instante não se misturam; a transação interativa leva o contexto, e
   um ROLLBACK não deixa contexto velho na conexão.
10. A RLS dos negócios bate com `funisAcessiveis` (acessos extras, funil restrito, `VER`).
