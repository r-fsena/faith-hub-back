# Publicação — correção da criação de eventos

**Data:** 26/12/2026. **Estado:** publicada e verificada.

Release: `FH-STUDIO-EVENT-CREATE-20261226-001`.

O proprietário autorizou nesta conversa: “Certo, publique essa correção por favor.” O escopo foi somente o Studio, conforme o [PR #16](https://github.com/r-fsena/faith-hub-web/pull/16).

## Resultado

- Ao abrir um evento novo, a página pública usa o formulário normalizado para preparar seu modelo. A tela deixa de acessar o título de um registro `null`.
- Na visão “Todas as unidades”, o formulário exige selecionar uma unidade da lista já autorizada. O mesmo ID é enviado no corpo e no cabeçalho, sem usar o identificador fixo `campus_sede`.
- Eventos existentes preservam sua unidade. A recarga dos IDs canônicos dos lotes após salvar e a recuperação de falha nessa recarga foram mantidas e testadas.

## Versão publicada

| Item | Referência |
|---|---|
| Studio | `https://studio.faithhubs.com` |
| SHA candidato | `1adc32fbee97777a33fc64bab58e7f546554eeda` |
| SHA integrado e publicado | `26b0baf4109fe6d5c5a68e9e1470891d86c619ec` |
| CI do PR | [SUCCESS](https://github.com/r-fsena/faith-hub-web/actions/runs/51988696699) |
| CI do merge | [SUCCESS](https://github.com/r-fsena/faith-hub-web/actions/runs/51989222301) |
| Amplify | App `d2lyt83fsceg0b`, branch `main`, job **167 — SUCCEED** |
| Baseline anterior | `ec747be5624d3b5d57d2beef8fd5617d01ef2f5c`, job 166 |

O job reportou seu resultado e o SHA real foi comprovado pela linha do guard de produção no log de build. A conferência posterior encontrou HTTP 200 no Studio e seus três arquivos de entrada JS/CSS; o bundle público contém a nova validação de unidade.

Autobuild, criação automática de branches e previews continuam desligados nos três apps. Configurações dos apps e variáveis da branch foram comparadas com o baseline; somente os dois pins normais de release do Studio mudaram. PWA permaneceu no job 218, site no job 25 e o código da API de comunidade permaneceu com o hash anterior. Esta publicação não alterou banco, pagamentos ou flags.

## Validação

- Erro original reproduzido no Chrome antes da correção, usando o componente real de Eventos e dados locais.
- Oito regressões do componente real passaram e foram incorporadas ao CI: evento `null`, `undefined` e existente, flags ligadas/desligadas e seleção de unidade.
- Testes de navegador de criação, edição, página pública e carrossel passaram. Incluem validação de campos/datas, criação, recarga dos lotes, publicação simulada da página, inscrições, descarte, escopo por unidade e recuperação sem repetir o POST após salvamento confirmado.
- Checkout de release limpo nos quatro repositórios, Node 22 e instalações novas pelos lockfiles, com política de dependências verificada.
- Antes do job, o publicador executou TypeScript do backend e builds do Studio e PWA. Os 53 testes do PWA passaram. O teste de criação no navegador foi repetido com as dependências do lockfile limpo.

Não foram criados eventos, inscrições, contas ou pagamentos de teste nas tabelas reais. O acesso ao navegador do usuário estava indisponível para inspeção de uma sessão autenticada em produção. A verificação de produção compreende o job, a prova de SHA, a configuração e os arquivos servidos; os testes funcionais utilizaram API local simulada.

## Outras pendências identificadas

Na comparação dos arquivos locais com os quatro repositórios e na consulta dos PRs abertos, nenhuma outra entrega funcional pronta para deploy foi identificada além desta correção.

| Frente | Estado e próximo requisito |
|---|---|
| Ingressos pagos / Asaas | Configuração e homologação financeira, com recebimento dedicado, percentual e operação de confirmação/conciliação/repasse. Não foi liberada por esta publicação. Repasse bancário automático ainda não foi implementado. |
| Virada automática de lotes | Código já publicado, com validação específica no MySQL com a automação ligada ainda pendente antes da ativação por igreja/evento. A validação para eventos gratuitos pode avançar separadamente do Asaas. |
| Dependências | 22 PRs abertos para triagem e validação de compatibilidade: backend 5, Studio 6, PWA 5 e site 6. Não foram classificados como prontos para produção nem incluídos neste deploy. |
| Vídeo na capa | Evolução futura adiada pelo proprietário; não há pacote pronto aguardando deploy. |

Os arquivos de rotinas administrativas e demonstração Palavra Viva/Inteligência preservados fora da release não representam outro módulo esperando publicação. O app nativo foi excluído da auditoria por instrução do proprietário.

## Evidência e reversão

Manifesto, baseline, logs dos gates, comprovação do job e verificações posteriores estão preservados no backend original em `.release-evidence/FH-EVENT-CREATE-PROD-20261226-001/`, com acesso privado. A revisão e o patch anteriores estão em `.release-evidence/FH-EVENT-CREATE-20261226-001/`.

Se houver regressão, revisar uma correção ou reversão do PR #16 em nova branch, mantendo os guards, com CI e novo manifesto antes de republicar. O baseline anterior está identificado acima. Não reutilizar jobs antigos para contornar o guard nem alterar banco, flags, PWA ou site para reverter a interface.
