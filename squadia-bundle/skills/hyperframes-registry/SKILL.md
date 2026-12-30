---
name: hyperframes-registry
description: Uso seguro do Registry curado de componentes/blocos HyperFrames no SquadIA (busca offline via creative_hyperframes_catalog_search, commit fixo, sanitização de CDN, injeção com namespacing de ids/classes e licenças). Use ao escolher blocos visuais prontos para uma composição.
---

# HyperFrames Registry (curado e offline)

O SquadIA não depende do registry remoto em tempo de render. O Component Manager baixa, na instalação autorizada do componente `hyperframes`, um **conjunto curado** de itens do repositório Apache-2.0 `heygen-com/hyperframes` no commit fixo `16ada556f04b074bfe166c5b5516cbee3a7e42ef` e os armazena em `<dataDir>/components/hyperframes/<hash>/registry/`.

## Itens curados

| Namespace | Item | Uso típico |
|---|---|---|
| `blocks` | `bar-chart-race` | Corrida de barras/dados animados |
| `blocks` | `cinematic-zoom` | Transição/zoom cinematográfico |
| `blocks` | `lt-clean-bar` | Lower-third limpo para nome/cargo |
| `blocks` | `whip-pan` | Transição rápida de câmera |
| `components` | `grain-overlay` | Textura de grão sobre a composição |

## Como usar

1. **Buscar** com `creative_hyperframes_catalog_search` (`query`, opcional `namespace`, `type: "block"|"component"`). A busca é local/offline e retorna nome, tipo, namespace, arquivos e caminho local.
2. **Selecionar por intenção**, não por hábito: lower-third para identificação, bar-chart-race para dados, cinematic-zoom/whip-pan para transição, grain-overlay para textura. Evite empilhar blocos decorativos sem função.
3. **Criar a composição** com `creative_hyperframes_create` e `components: ["grain-overlay", ...]` (ou descreva no prompt). O gerador injeta o item com **namespace de ids/classes** (`<prefix>-...`) para não colidir com o restante da cena, e aplica o CSS escopado.
4. **Ajustar acessibilidade/legibilidade**: blocos prontos não conhecem o brand kit; valide contraste, tamanho mínimo de texto, safe areas e texto cortado com `creative_hyperframes_validate`. Substitua textos/cores para a marca do cliente.
5. **Registrar a origem** no raciocínio/entrega (item do Registry curado no commit fixo) e cumprir o `THIRD_PARTY_NOTICES.md` do ZIP exportado.

## Sanitização e segurança

- Os HTMLs originais do registry podem referenciar CDNs. O adaptador aplica `sanitizeRegistryItemHtml`: remove tags/atributos remotos (`http(s)://`, `//`), `@import`/`url()` remotos, scripts remotos e URLs `javascript:` antes de usar. **Nunca** reintroduza CDN, fontes remotas ou scripts de terceiros na composição.
- O gate estático (`scanHyperframesSecurity`) roda mesmo após a sanitização; `fetch`, `eval`, `require`, Tauri, iframe, storage etc. continuam bloqueados.
- Não baixe itens arbitrários da internet durante a produção. Se precisar de um bloco que não está no catálogo curado, implemente-o com HTML/CSS/JS/GSAP original seguindo o contrato HyperFrames (`class="clip"`, `data-start/data-duration/data-track-index`, GSAP local e timeline pausada) e mantenha tudo offline e licenciado.
- Componentes visuais não substituem revisão: marque elementos decorativos com `data-layout-allow-overflow` apenas quando apropriado (ex.: brilho/anel decorativo) e confirme que nada cobre texto/CTA.

## Limitações

- O catálogo local contém apenas o conjunto curado; não é o registry completo. `catalog_search` não faz rede e não atualiza sozinho — atualizações exigem reinstalação autorizada do componente em commit posterior.
- Itens do Registry são Apache-2.0 (HyperFrames); mantenha o aviso no projeto/ZIP.
