---
titulo: Conectar um número de WhatsApp
area: configuracoes
telas: [/configuracoes/canais, /configuracoes/canais/whatsapp/:id]
papeis: Só o Admin cadastra, conecta, desconecta, pausa e exclui canais.
palavras-chave: [whatsapp, qr code, ligações, recusar ligação, conectar número, desconectar, aquecimento, limite diário, banimento, canal, pausar número]
---
# Conectar um número de WhatsApp

Este artigo é do canal "WhatsApp" por QR code. Para a API oficial da Meta (sem QR, com templates), veja "Conectar o WhatsApp oficial (API da Meta) e usar templates".

1. Abra **Configurações > Canais**, clique em **Novo canal** e escolha WhatsApp.
2. Na tela do canal, em **Conexão**, aparece o QR code ao vivo, com contagem regressiva (ele se renova sozinho). O passo a passo na tela explica quem nunca conectou.
3. No celular do número, abra o WhatsApp, vá em aparelhos conectados e leia o QR.
4. Quando conectar, a tela mostra o número e o botão **Desconectar**. O mesmo celular não pode ficar em dois canais.

## Proteções do número
A tela mostra os envios de hoje contra o limite, o ritmo entre envios e o **aquecimento** (nos primeiros 14 dias o limite diário sobe aos poucos). Há pausar e retomar. O CRM pausa sozinho depois de falhas seguidas ou de limite imposto pelo WhatsApp. Reconectar pelo CRM tira a pausa automática.

Se o número desconectar, as campanhas esperam e o Atendimento não envia até reconectar.

## Ligações
Sem a opção **Fazer e atender ligações pelo CRM** (abaixo), o CRM não atende as ligações do número. Quando alguém liga para o número (voz ou vídeo), o CRM registra um aviso na conversa do contato ("Ligação de voz recebida pelo WhatsApp às 14:05…"), sobe a conversa na lista e avisa o responsável (ou os líderes do setor da fila, ou os Admins). Nenhuma ligação aparece no histórico de ligações.

No detalhe do número, em **Ligações**, o Admin escolhe:
- **Recusar ligações automaticamente** (desligado por padrão). Desligado, o celular do número continua tocando. Ligado, a ligação é recusada na hora e o aviso na conversa diz "recusada automaticamente".
- **Mensagem ao recusar**: o texto enviado ao contato depois da recusa (até 1000 caracteres). Deixe vazio para só recusar, sem mensagem. Contato que pediu para não receber mensagens não recebe o texto.

Se o WhatsApp não aceitar a recusa, a ligação é registrada como não recusada e nenhuma mensagem é enviada.

## Ligações pelo CRM
Com a opção **Fazer e atender ligações pelo CRM** ligada (Admin, no detalhe do número, em **Ligações**), as ligações de voz do número tocam no CRM e saem dele:
1. Ligue a opção: aparece um QR code. No celular do número, abra o WhatsApp › **Aparelhos conectados** › **Conectar um aparelho** e leia o QR. É um aparelho a mais, como o WhatsApp Web; as mensagens continuam iguais.
2. Quando aparecer **Conectado**, pronto. A recusa automática deixa de valer para as ligações de voz (as de vídeo continuam sendo recusadas, se ela estiver ligada).
- **Receber:** a ligação toca para os atendentes livres da fila do número por até 45 segundos; quem atender primeiro fica com ela. Se ninguém atender, ela fica como perdida. Atender no próprio celular também vale: o CRM para de tocar.
- **Fazer:** no contato, na conversa ou em Atendimento › Ligações › **Nova ligação**, escolha **Ligar pelo WhatsApp** e o número.
- O áudio passa pelo navegador: permita o microfone quando o navegador pedir. As ligações ficam no histórico, com gravação e transcrição como as outras.
- Para parar, desligue a opção: o aparelho é desconectado do WhatsApp.
