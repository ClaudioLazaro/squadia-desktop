# Da oferta ao resultado

## Primeiro ciclo

1. No primeiro acesso, informe nome e oferta, confira o resumo e selecione **Planejar campanha**. Volte à engrenagem **Configurações** para editar o cadastro. As conexões podem ficar para depois. Defina a meta, oferta, prazo e teto total.
2. Em **Campanhas**, escolha **Revisar plano** e depois **Solicitar proposta à agência**. Use o botão com o número do pedido para consultá-lo. A demanda vai para a equipe da empresa selecionada. Revise as peças em **Materiais**. O rascunho fica no armazenamento do navegador por empresa. Evite inserir dados confidenciais e URLs com segredos.
3. Selecione **Já tenho os materiais** quando estiver pronto. Em **Configurações**, conecte a Meta e confira a conta em reais e a página do Facebook. A opção guiada prepara tráfego para site, público amplo no Brasil e uma ou duas imagens HTTPS. Use apenas campanhas fora de categorias especiais. Outras metas orientam a estratégia, mas o envio guiado sempre otimiza cliques. Para segmentação local ou outro objetivo, configure a mídia no gerenciador apropriado.
4. Teste a página e envie um contato de teste pelo celular fora da rede local. Confira se apareceu em **Clientes**. O aplicativo pede confirmação manual desse teste. A publicação local não fornece um endereço público por si só.
5. Revise imagens, texto, limite e prazo. A campanha é criada pausada. Conjunto e anúncios são configurados como ativos sob a campanha pausada. O período programado começa dez minutos após a preparação, mesmo se a aprovação atrasar. Em caso de falha, confira os objetos já criados antes de repetir.
6. Para ativar, confira a configuração na Meta e confirme o orçamento em **Campanhas**. A integração verifica conta, valor e anúncios elegíveis. Campanhas com orçamento exclusivo no conjunto exigem ativação na Meta. Confira a entrega efetiva no gerenciador e os dados em **Resultados**.
7. Em **Clientes**, registre a qualificação. Selecione ganho, informe o valor e confirme. Cada contato admite uma venda corrente em reais. Corrigir o valor preserva a data. Sair de ganho retira a venda do cálculo. Não há conciliação de pagamentos, múltiplos pedidos por contato ou reembolso parcial.
8. Em **Resultados**, compare períodos, objetivos, campanhas e anúncios. Solicite análise da equipe e avalie um teste antes de alterar orçamento. Duas imagens recebem entrega otimizada pela plataforma, sem garantia de distribuição aleatória.

## Medição

A campanha guiada envia os IDs da Meta em `utm_campaign`, `utm_term` e `utm_content`, respectivamente campanha, conjunto e anúncio. Um formulário externo deve preservar esses dados e integrá-los à entrada de contatos. O webhook aceita `attribution` com `campaignId`, `adSetId`, `adId`, `creativeId`, `variant`, `page` e `channel`. Mantenha a chave de integração no servidor. A seleção manual de outra campanha substitui os vínculos anteriores. Os identificadores de URL são declaratórios.

A visão usa o fuso da conta Meta e agrupa os contatos pela data de entrada. Soma vendas com valor confirmado até o momento para os contatos atribuídos a campanhas com entrega no intervalo. Contatos sem correspondência ficam separados. A taxa de conversão é vendas confirmadas divididas por contatos. O ROAS é receita registrada dividida pelo investimento, sem deduzir custos. A comparação é descritiva. A qualificação depende de passagem pelo estágio correspondente. Relatórios antigos mantêm as definições da época.

Os dados do CRM local e o histórico são da instância. Use instâncias separadas para clientes que precisem de isolamento. O arquivo local de contatos deixa de descartar os mais antigos ao superar dois mil registros. Planeje retenção e backup seguro. Registros descartados anteriormente não são recuperados.

## Monitoramento opcional

Em **Resultados**, abra **Relatórios e limites de gasto**. Escolha o relatório semanal e, se desejar, valores diários por campanha. Aprove as regras. O primeiro relatório é salvo na próxima verificação e os seguintes a cada sete dias. A cada cinco minutos o servidor local consulta o gasto diário para as regras cadastradas. Ao atingir o valor, solicita a pausa. A retomada é manual.

O aplicativo precisa estar aberto, conectado e com credenciais válidas. Atrasos da plataforma podem gerar gastos adicionais. Use os controles nativos de orçamento da Meta. Fechar o computador interrompe as rotinas locais, mas anúncios publicados podem continuar. Não há serviço remoto incluído.

## Validação antes de liberar

Use uma conta de teste com permissões adequadas. Verifique a versão da API da Meta, a criação dos objetos, o rastreamento de uma submissão, o bloqueio diante de divergência de verba e a conciliação da venda. Valide nas três plataformas de desktop. Não use verba de produção para esses testes.
