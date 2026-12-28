---
name: artefatos-entregaveis
description: Padroniza como gerar e anexar entregáveis (documentos, HTML, imagens, roteiros, relatórios) como artefatos da tarefa no Paperclip, com nomenclatura e resumo no chat.
---

# Artefatos e Entregáveis

Toda entrega relevante (documento, roteiro, criativo, relatório, pesquisa, guia de marca) deve existir como **arquivo anexado ao artefato da tarefa**, não apenas como texto no chat. Um caminho local no workspace não é visível para o usuário.

## Como entregar

1. **Crie o arquivo** no workspace da tarefa com nome claro e data, por exemplo:
   - `vsl-<oferta>-<AAAA-MM-DD>.md`
   - `criativos-<campanha>-<AAAA-MM-DD>.md` e `.html`
   - `identidade-visual-<marca>.md` e `.html`
   - `pesquisa-<tema>-<AAAA-MM-DD>.md`
   - `relatorio-<cliente>-<periodo>.md`
2. **Anexe como artefato** usando a ferramenta disponível no ambiente:
   - Se a ferramenta `register_deliverable` estiver disponível, use-a com o caminho relativo do arquivo, nome, tipo de conteúdo, tamanho e hash (é o caminho preferido em runs nativos).
   - Caso contrário, use o script de upload de artefato do Paperclip:
     `bash skills/paperclip/scripts/paperclip-upload-artifact.sh <arquivo> --title "<título>" --issue <issueId>`
     (siga a documentação de artefatos do Paperclip disponível no workspace).
   - Nunca anexe arquivos temporários, rascunhos ou segredos (tokens, chaves, `.env`).
3. **Resuma no chat** apenas: resumo executivo (até 5 linhas), lista dos arquivos anexados e 1 próximo passo claro.
4. **Formatos recomendados por tipo**:
   - Documentos e roteiros: Markdown (`.md`) legível e editável.
   - Templates visuais, landing pages e guias de marca: HTML/CSS autocontido (sem dependências externas quebradas).
   - Imagens finais: PNG/SVG quando houver conector de renderização; caso contrário, entregue o HTML pronto e indique o conector a ligar em **Plugins/Apps**.
   - Dados tabulares: CSV.
   - Relatórios executivos: Markdown (ou HTML/PDF se houver ferramenta de conversão).

## Regras

- Um arquivo por entregável, com conteúdo completo e pronto para uso (sem placeholders `{{...}}` ou `TODO`).
- Se o arquivo depender de aprovação interna (preço, garantia, verba), marque claramente `[VALIDAR INTERNAMENTE]` no ponto exato.
- Verifique se o arquivo foi realmente anexado antes de concluir a tarefa; se o upload falhar, avise no chat com o que deu errado e entregue o conteúdo em bloco de código como alternativa.
- Adapte a explicação ao perfil do usuário: explique o que é o arquivo e como usar em 1–2 linhas simples.
