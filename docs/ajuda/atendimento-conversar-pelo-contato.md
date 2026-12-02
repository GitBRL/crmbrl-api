---
titulo: Conversar com o contato pelo WhatsApp a partir do contato, do negócio e da atividade
area: atendimento
telas: [/contatos/:id, /funis, /atividades, /atendimento/:conversaId]
papeis: Quem usa o Atendimento (Admin, C-level, líder e membro de Comercial ou CS).
palavras-chave: [whatsapp, conversar pelo whatsapp, botão whatsapp, contato, negócio, atividade, quadro, começar conversa, template, whatsapp oficial, sem telefone, conversa em aberto]
---
# Conversar pelo WhatsApp a partir do contato

Você começa ou retoma uma conversa de WhatsApp sem sair do CRM, direto de onde o contato aparece.

## Onde fica o botão
- **Detalhe do contato**, ao lado dos botões de ligar.
- **Detalhe do negócio** e a aba **Cliente** do negócio.
- **Detalhe da atividade**, quando ela tem contato com telefone (em destaque nas atividades do tipo WhatsApp).
- **Cartão do quadro de funis**: item **Conversar pelo WhatsApp** no menu do cartão.

## O que acontece ao clicar
1. Se o contato **já tem uma conversa em aberto** no WhatsApp, o CRM leva você para ela no Atendimento. Não cria outra.
2. Se não tem, abre a janela **Conversar pelo WhatsApp**: escolha o número (se houver mais de um), escreva a mensagem e clique em **Enviar**. A conversa nova fica com você, na fila padrão do canal, e o CRM abre ela no Atendimento.
3. Se outra pessoa já atende esse contato e você não vê a conversa, a janela avisa quem está com ele e nada é criado.

## WhatsApp oficial e templates
No número do **WhatsApp oficial** (API da Meta) uma conversa nova não aceita texto livre: a primeira mensagem é um **template aprovado pela Meta**. A janela mostra a lista de templates aprovados; escolha um, preencha as variáveis e envie. Depois que o cliente responde, a conversa segue como qualquer outra (veja "Responder uma conversa"). Se não houver template aprovado, peça a quem configura o canal para sincronizar ou criar um na Meta.

## Quando o botão não aparece ou está desligado
- Você não usa o Atendimento (por exemplo, Marketing): o botão não aparece.
- O contato **não tem telefone**: no detalhe o botão fica desligado com o aviso "Contato sem telefone"; nas listas e cartões ele some. Preencha o telefone no cadastro do contato.
- Nenhum WhatsApp ativo: a janela mostra "Nenhum WhatsApp conectado". Só Admin e C-level conectam números, em Configurações > Canais.
