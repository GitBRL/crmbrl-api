---
titulo: Conectar a agenda do Google e criar reuniões com Google Meet
area: atividades
telas: [/configuracoes/agenda-google, /agenda, /atividades]
papeis: Cada pessoa conecta a própria agenda. O Admin cadastra o app do Google e vê quem conectou.
palavras-chave:
  [
    google,
    google agenda,
    google calendar,
    meet,
    google meet,
    link da reunião,
    videochamada,
    conectar agenda,
    reconectar,
    ocupado,
    ocupado (google),
    sincronizar,
    tentar de novo,
    convite,
    convidar o contato,
  ]
---

# Agenda do Google e Google Meet

Quem conecta a **própria agenda do Google** ao CRM passa a ter, para cada **reunião** em que é responsável:

- um **evento na agenda do Google**, criado e atualizado pelo CRM (título, horário, descrição com contato, negócio e link para a atividade);
- um **link do Google Meet**, quando a opção **Gerar link do Google Meet** está marcada (vem marcada);
- os horários ocupados da agenda do Google aparecendo como **Ocupado (Google)** na [Agenda dos times](agenda-agenda-dos-times.md), e avisos de conflito ao marcar reunião.

Antes, o Admin precisa cadastrar o **app do Google** em **Configurações > Apps de login** (veja [Apps de login](integracoes-apps-de-login.md#como-criar-o-app-do-google)).

## Conectar a minha agenda

1. Abra **Configurações > Meu perfil**, cartão **Agenda do Google**.
2. Clique em **Conectar com o Google**. Abre uma janela do Google: escolha a conta e **deixe marcada a permissão de ver e editar eventos da agenda**.
3. A janela se fecha e a tela mostra **Conectada**, com o e-mail da conta.

Ao conectar, as suas reuniões futuras ainda não concluídas vão para o Google (até 200 de uma vez).
Se você desmarcar a permissão da agenda, o CRM avisa que não pode continuar: conecte de novo e marque a permissão.
Conecte no **mesmo navegador** em que você está logado no CRM: o link da janela do Google não serve em outro navegador nem para outra pessoa.
Se reconectar com **outra conta Google**, as reuniões saem da conta antiga e vão para a nova.

## Reunião com Meet

- Ao criar ou editar uma atividade do tipo **Reunião**, quando o responsável tem a agenda conectada, aparecem:
  **Gerar link do Google Meet** (marcado) e **Convidar o contato por e-mail** (desmarcado).
- Ao salvar, a reunião mostra **Enviando para a agenda do Google…** por alguns segundos (depois **Na agenda do Google**). Depois aparece o link do Meet, com **Copiar** e **Entrar**, e o link do evento no Google Agenda, na atividade, na agenda e na linha do tempo do contato.
- **Convidar o contato:** o Google manda o convite para o e-mail do contato. Sem e-mail no contato, ninguém é convidado. Desmarcar a opção tira só o contato (ele recebe o aviso); quem você adicionou direto no Google continua. Cancelar a reunião avisa o contato convidado.
- Mudou o horário, o título ou o responsável? O CRM atualiza o evento (ou o tira da agenda do antigo responsável e cria na do novo). Concluída continua no Google; **cancelada ou excluída sai** da agenda do Google.
- Os eventos criados pelo CRM **não** aparecem como "Ocupado (Google)": a reunião já está na agenda do CRM.

## Ocupado (Google)

Os compromissos da agenda do Google aparecem na Agenda dos times como blocos discretos **Ocupado (Google)**. Só o dono vê o título do compromisso; os outros veem apenas "Ocupado (Google)". Não aparecem: eventos marcados como "Disponível" (inclusive os de dia inteiro) e eventos recusados. A leitura é guardada por até 5 minutos.
Se o Google não responder, a agenda mostra o aviso de que os horários do Google não puderam ser lidos, e o resto funciona normalmente.

## Quando algo dá errado

- **"Não foi possível sincronizar com o Google"** na reunião: clique em **Tentar de novo**. O CRM já tenta sozinho algumas vezes quando o Google está instável.
- **Reconectar a agenda do Google:** o Google deixou de aceitar o acesso (senha trocada, acesso removido na conta Google, app trocado pelo Admin). Você recebe uma notificação no sino; abra **Configurações > Meu perfil**, cartão **Agenda do Google** e clique em **Reconectar**. Enquanto isso, as reuniões não são enviadas.
- **"Conecte a agenda no mesmo navegador em que você está logado no CRM":** a janela do Google voltou num navegador sem o seu login no CRM. Entre no CRM e clique em **Conectar a agenda do Google** de novo.
- **"O app do Google ainda não foi cadastrado":** peça ao Admin para cadastrar em **Configurações > Apps de login**.
- **Desconectar:** em **Configurações > Meu perfil**, cartão **Agenda do Google**, **Desconectar**. Os eventos já criados ficam na sua agenda do Google.
