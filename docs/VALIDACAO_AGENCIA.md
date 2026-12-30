# Critérios de lançamento da agência

**Situação atual** — revisão de interface, sem autorização de distribuição pública. A referência do motor é `f1e898492a200ed160d3ea46c11bd190ac413fb7`.

## O que mudou na experiência

| Problema observado | Mudança verificável |
| --- | --- |
| Em 390 px os atalhos e a navegação consumiam cerca de metade da tela inicial | Seletor de seção nas larguras pequenas, acesso à conta por engrenagem e ação prioritária em Início |
| O cadastro antecipava configurações de integração | Nome e oferta obrigatórios, público e região opcionais, resumo antes do primeiro plano |
| Era possível criar uma demanda sem explicar a entrega | Campo de pedido por especialista e confirmação do escopo da campanha |
| A solicitação se perdia ao trocar de aba | O rascunho local mantém a referência do pedido atual e da campanha criada |
| A comunicação vinha antes do acompanhamento comercial | Lista de contatos, busca, filtro e registro de venda antes dos modelos de mensagem |
| A tabela exigia deslocamento lateral no celular | Cartões em telas estreitas e região acessível pelo teclado |
| A abertura de configurações podia repetir chamadas | Diagnóstico sob demanda e função estável |

## Evidência disponível

- 24 testes focados passaram. No repositório do motor, execute `pnpm exec vitest run ui/src/pages/squadia/agency-journey.test.tsx server/src/routes/squadia/growth.test.ts packages/plugins/plugin-squadia-stack/tests/handlers.test.ts` com as dependências do projeto instaladas.
- A verificação em Chromium usou componentes da agência e estilos compilados, com navegação externa, contexto e APIs simulados. Foram avaliados Início, Campanhas, Clientes, Resultados, Minha agência, Configurações, cadastro e proposta em 320 e 1024 px no tema claro e 390, 768 e 1440 px no escuro. A checagem automática com axe-core não apontou violações nas regras selecionadas. Não cobre todas as combinações nem a janela nativa.
- O checkout parcial não contém todas as dependências para verificar os tipos e compilar o produto integrado. Não há evidência de aceitação com clientes reais.

## Pendências antes de distribuir

Registre versão, plataforma, responsável, evidência e resultado por item. Interrompa a liberação se houver gasto sem autorização, duplicação, perda de dados, exposição de outra empresa ou valor financeiro incorreto.

- [ ] Em checkout completo, confirmar o gitlink, verificar tipos, testar e compilar a UI, regenerar a UI embarcada no servidor e gerar os instaladores conforme o guia de release. Validar Linux, Windows e macOS em instalação limpa e atualização. O submódulo deve continuar acessível após o merge.
- [ ] Verificar as duas barras laterais do Paperclip, atalhos, retorno do Studio, acesso a Solicitações, troca de empresa e comportamento sem empresa selecionada. Revisar traduções e textos longos, zoom a 200%, teclado e leitor de tela.
- [ ] Confirmar os limites de isolamento. Os contatos e as credenciais locais são por instância. Não habilitar uso compartilhado entre clientes sem validar segregação. Conferir retenção, backup, restauração e exclusão de dados.
- [ ] Usar uma conta de teste Meta. Validar permissões e versão da API, retorno OAuth, campanha pausada, conta e orçamento divergentes, rejeição de mídia e recuperação de falha parcial. Qualquer veiculação com gasto exige aprovação separada.
- [ ] Fazer uma submissão pública a partir de outra rede, conferir IDs, registrar uma venda de R$ 123,45, corrigir o valor e retirar a venda. Conferir o relatório e a comparação com duas campanhas. Testar o caso de ausência de dados.
- [ ] Testar rede indisponível, reinício durante a preparação, repetição do pedido e duas janelas abertas. O rascunho local não garante idempotência entre dispositivos. Verificar as pausas com dados simulados e o comportamento com o app fechado.
- [ ] Testar o retorno à versão anterior com cópia protegida dos dados e credenciais. Não remover arquivos de clientes durante a reversão.

## Teste com usuários iniciantes

Peça a cinco pessoas sem experiência em mídia paga que executem o roteiro sem instruções de navegação. Use dados fictícios, sem permitir mídia real. Registre tempo, hesitações, necessidade de ajuda e interpretação do resultado.

1. Divulgar uma oferta local com limite de R$ 500 em 14 dias e solicitar materiais.
2. Fechar e voltar ao pedido, identificar o que foi criado e se já há gasto.
3. Encontrar um contato, registrar a venda e conferir a origem.
4. Escolher entre duas campanhas com mesmo objetivo, uma com mais contatos e outra com mais vendas e maior retorno. Explicar qual escolheria e por quê.
5. Corrigir uma venda lançada por engano e confirmar o impacto no relatório.

Critério sugerido para o piloto: pelo menos quatro das cinco pessoas completam cada tarefa sem ajuda. Todas devem identificar corretamente a autorização de gasto. Investigue e corrija qualquer erro que afete dinheiro ou privacidade antes de repetir o teste.
