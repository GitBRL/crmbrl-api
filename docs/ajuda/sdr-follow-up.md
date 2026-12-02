---
titulo: Follow-up do SDR com IA (retomar o lead que parou de responder)
area: configuracoes
telas: [/configuracoes/sdr/follow-up, /configuracoes/sdr/simulador, /atendimento]
papeis: Só o Admin configura. Quem atende vê na conversa quando sai o próximo follow-up.
palavras-chave: [sdr, ia, follow-up, retomar, lead sumiu, sem resposta, tentativas, horário de envio, template, janela de 24 h, encerrar, desqualificar, passar para a equipe]
---
# Follow-up do SDR com IA

Quando o lead para de responder, a IA pode retomar a conversa sozinha, numa sequência de mensagens que você define. Fica em **Configurações > SDR com IA > Follow-up** (só o Admin).

**Importante:** o follow-up manda mensagem a lead real, por isso vem **desligado**. Ele só vale nos canais em **modo automático**; no modo sugestão, quem cuida da conversa decide.

## 1. Tentativas (de 1 a 5)
Cada tentativa tem:
- a **espera**: quanto tempo depois da mensagem anterior sem resposta (de 5 minutos a 30 dias). A 1ª conta da última mensagem da IA; cada uma das seguintes conta da anterior;
- o **modo**:
  - **A IA escreve**: você dá a instrução (por exemplo "Pergunte se ficou alguma dúvida, sem pressionar") e a IA escreve uma mensagem curta, com o histórico da conversa e a base de conhecimento. Um follow-up nunca qualifica nem desqualifica o lead;
  - **Texto fixo**: um texto pronto, com as variáveis das respostas rápidas (`{{contato.primeiroNome}}`, `{{saudacao}}`…). `{{usuario.nome}}` é o nome da assistente. Não gasta tokens.

## 2. Horário de envio
**A qualquer hora**, **o horário do canal** (canal sem horário = qualquer hora) ou **um horário próprio**. Fora do horário, a tentativa espera a próxima abertura (com alguns minutos de diferença entre as conversas, para não saírem todas juntas). Mudar as esperas ou o horário vale também para os follow-ups já marcados.

## 3. Ao terminar
Se a última tentativa ficar sem resposta pelo tempo que você escolher, a IA faz uma destas coisas (nenhuma manda mensagem ao lead):
- **Deixar com a IA**: ela responde se o lead voltar;
- **Resolver a conversa** (padrão): resolve sem pesquisa de satisfação, com o aviso "Conversa resolvida pela IA: o lead não respondeu ao follow-up." Se o lead escrever de novo, começa uma conversa nova e a IA atende;
- **Passar para a equipe**: a conversa vai para a fila com o resumo (no BI, motivo "Sem resposta ao follow-up");
- **Desqualificar o lead**: com o motivo "O lead não respondeu ao follow-up.".

## 4. WhatsApp oficial fora da janela de 24 h
Depois de 24 h sem mensagem do lead, a Meta só aceita **template aprovado**. Em cada canal do WhatsApp oficial, escolha um template aprovado (só texto, sem mídia) e preencha as variáveis do corpo; ele sai como o último follow-up. Sem template, a sequência termina ali e vale o "ao terminar". No Instagram e no Messenger, depois de 24 h sem mensagem do lead não é possível enviar: a sequência termina ali.

## O que interrompe a sequência
- O lead responde: a IA responde e a sequência recomeça do zero;
- uma pessoa escreve, assume ou devolve a conversa, ou a IA qualifica, desqualifica ou passa para a equipe: nada fica agendado. Depois de **Devolver para a IA**, a sequência só recomeça quando a IA mandar a próxima mensagem (por exemplo, ao responder o lead);
- se a IA escrever algo que não serve para retomar (vazio ou pedindo outra ação), aquela tentativa não sai e a próxima segue o calendário;
- contato com opt-out, canal ou SDR desligado: a conversa passa para a equipe, sem mensagem;
- orçamento de tokens esgotado ou limite da conversa: o follow-up não sai e vale o "ao terminar".

## Onde acompanhar
- Na conversa, a faixa do SDR mostra "Follow-up 2 de 3: em 1 hora" ou "Sem resposta: resolver a conversa em…", e a linha do tempo mostra cada follow-up;
- no **Simulador**, o botão **Simular follow-up (o lead não respondeu)** mostra a próxima tentativa;
- no BI, painel **SDR com IA**: **Follow-ups enviados** e **Responderam ao follow-up**.
