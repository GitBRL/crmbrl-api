---
titulo: Prospecção com a IA (a IA inicia a conversa com contatos da base)
area: disparos
telas: [/prospeccao, /contatos, /configuracoes/sdr, /bi/sdr]
papeis: Admin e líderes criam, pausam, retomam e cancelam. Admin e C-level veem todas; o líder vê as da área dele e as próprias. Membros não usam.
palavras-chave: [sdr, ia, prospecção, prospectar, iniciar conversa, whatsapp, lote, objetivo, template, limite diário, horário de envio, pausar, cancelar]
---
# Prospecção com a IA

Com a prospecção, a assistente virtual (SDR com IA) **inicia a conversa** pelo WhatsApp com contatos que ainda não escreveram: um contato de cada vez (botão **Prospectar com a IA** no contato ou no negócio) ou em lote (seleção na lista de contatos, ou a página **Prospecção com IA**, com um segmento). Quando o contato responde, a IA segue como em qualquer conversa: qualifica, faz follow-up e passa ao Comercial.

**Importante:** a IA manda mensagem a pessoas que não pediram contato. Por isso há limites por dia, horário de envio e intervalo entre as mensagens: eles protegem o número da empresa de bloqueio pelo WhatsApp.

## Antes de começar
- O canal precisa ser **WhatsApp** (número conectado) ou **WhatsApp oficial** (sem erro de conexão), com o **SDR com IA no modo automático** (o Admin liga em Configurações > SDR com IA). Instagram, Messenger, chat do site e e-mail não permitem iniciar conversa.
- A lista de canais mostra quantas mensagens de prospecção ainda cabem hoje em cada um.

## A primeira mensagem
- **WhatsApp:** escreva o **objetivo** (de 10 a 600 caracteres), por exemplo "Convidar para o Salus de 18/12" ou "Retomar o contato e oferecer o diagnóstico gratuito". A IA escreve uma mensagem curta: apresenta-se como assistente virtual da empresa, diz por que está entrando em contato, faz uma pergunta só, não fala de preço e diz que a pessoa pode pedir para não receber mais mensagens.
- **WhatsApp oficial:** a conversa começa por um **template aprovado** (só texto, sem mídia), com as variáveis do corpo preenchidas (`{{contato.primeiroNome}}`…). A IA assume quando o contato responder; o objetivo orienta a conversa.
- Se a IA escrever algo que não serve (vazio, pedindo outra ação ou repetindo as instruções), nada sai e o contato fica como **Falhou**, com o motivo.

## Quem fica de fora
A prévia (e de novo a hora do envio) deixa de fora, com o motivo: contato sem telefone, excluído, com opt-out, marcado para não ser contatado por WhatsApp, com negócio aberto no Comercial ou no CS, cliente (negócio ganho no Comercial), em conversa aberta com a equipe, **esperando resposta da equipe** (escreveu e ninguém respondeu ainda), já atendido pela IA em outra conversa ou prospectado nos últimos dias (padrão: 30). Se o contato mudar entre a prévia e o envio, nada sai para ele.

Ter um responsável na equipe **não** impede a prospecção (quase todo contato tem o de quem o criou ou importou). Quando a IA qualifica o lead, ele vai para o Comercial pelo rodízio, como qualquer lead da IA.

## Em lote
Escolha o nome, o canal, o objetivo (e o template, no oficial), o **limite por dia** (padrão 40), o **intervalo entre as mensagens** (sorteado, padrão de 2 a 5 minutos) e o **horário de envio** (padrão: qualquer horário, todos os dias; dá para restringir). A **prévia** mostra quantos recebem, quantos ficam de fora (por motivo), uma amostra e quanto tempo deve levar. Depois de criada, a prospecção envia um contato de cada vez, respeitando o horário e os limites; nunca manda duas vezes para o mesmo contato.

Além do limite de cada prospecção, há o **limite diário por canal**, que soma todas as prospecções (padrão 60), e, no WhatsApp comum, o **limite do próprio número** (com o aquecimento), que conta tudo o que o número já mandou no dia. Chegou a um deles, a prospecção espera o horário de envio do dia seguinte: a mensagem nunca sai de madrugada. Se o número ficar no limite, pausado ou desconectado e o horário de envio de hoje acabar, a mensagem não sai (fica como falha) em vez de ficar para depois. O Admin muda esse limite e os dias mínimos entre duas prospecções do mesmo contato em Configurações > SDR com IA > Temperatura e limites > Prospecção.

## Um contato só
No contato ou no negócio, **Prospectar com a IA** mostra se o contato pode ser prospectado e, se puder, a IA envia na hora. Fora do horário de envio, ou com o limite do canal ou do número esgotado, o aviso diz quando a mensagem vai sair. Clicar de novo enquanto a mensagem ainda não saiu não cria outra prospecção: mostra a que já existe.

## Quando o contato responde
- A IA segue a conversa, qualifica e faz o follow-up como em qualquer lead.
- Se ele pedir para não receber mais ("sair", "parar", "não quero receber", "me tira da lista"…), o CRM marca o **opt-out** na hora, a IA se despede e a conversa vai para a equipe. Ele não entra em novas prospecções nem campanhas.
- Se a primeira mensagem não chegou a sair (por exemplo, o número não tem WhatsApp), o contato fica como **Falhou**, a IA para e a conversa aberta pela prospecção é encerrada; nenhum follow-up é enviado.

## Acompanhar, pausar e cancelar
Na página **Prospecção com IA**, cada prospecção mostra os enviados, quantos responderam e quantos foram qualificados. No detalhe, cada contato tem a situação, o motivo, quando a mensagem saiu, se respondeu e a situação na IA (com o link da conversa).
- **Pausar** e **Cancelar** valem na hora: a mensagem que a IA estiver escrevendo não sai. Cancelar marca os pendentes como cancelados.
- O sistema também pausa sozinho (e avisa quem criou) quando o orçamento de tokens acaba, o canal desconecta ou sai do modo automático, ou o template deixa de estar aprovado. Resolva e clique em **Retomar**.

## No BI
No painel **SDR com IA**: **Contatos prospectados**, **Responderam à prospecção**, **Qualificados pela prospecção** e a tabela **Prospecção pela IA** (por prospecção).
