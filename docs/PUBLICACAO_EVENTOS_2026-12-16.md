# Publicação de Eventos — 16/12/2026

Release: `FH-EVENTS-PROD-20261216-001`.

**Estado: publicação concluída e ativação confirmada em 16/12/2026.** Backend, Studio, PWA e site público foram publicados; as sete flags foram efetivadas nas quatro igrejas elegíveis. A releitura posterior confirmou `APPLIED_CONFIRMED`, 28 registros presentes e nenhuma inserção pendente. O recebimento de ingressos pelo Asaas e a virada automática de lotes continuam desativados.

A publicação foi autorizada pelo proprietário nesta conversa em 16/12/2026: “Caso não, por favor siga com a publicação em produção.” O escopo abrange o novo módulo de Eventos, suas dependências de runtime e a ativação por tenant com direito ao módulo. O recebimento real pelo Asaas e a automação de virada de lotes permanecem desativados.

## Componentes e versões

| Componente | SHA completo aprovado | CI da versão integrada | Publicação |
|---|---|---|---|
| Backend | `4b74004f0175c1a9774d635c06125921e1be7006` | [CI aprovado](https://github.com/r-fsena/faith-hub-back/actions/runs/49859090604) | 24 funções existentes; atualização apenas de código, seguida de correção pontual da communityApi |
| Studio | `ec747be5624d3b5d57d2beef8fd5617d01ef2f5c` | [CI aprovado](https://github.com/r-fsena/faith-hub-web/actions/runs/49853210329) | Amplify job 166 — SUCCEED |
| PWA | `af9158cd7eb2428f87aa6ed66453a1824a00ed94` | [CI aprovado](https://github.com/r-fsena/faith-hub-pwa/actions/runs/49853205320) | Amplify job 218 — SUCCEED |
| Site/LP pública | `de0a184c7576fafc20548c061a5ddf289fe93994` | [CI aprovado](https://github.com/r-fsena/faith-hub-site/actions/runs/49852770806) | Amplify job 25 — SUCCEED |

PRs: [backend #18](https://github.com/r-fsena/faith-hub-back/pull/18), [correção de CORS #19](https://github.com/r-fsena/faith-hub-back/pull/19), [Studio #15](https://github.com/r-fsena/faith-hub-web/pull/15), [PWA #8](https://github.com/r-fsena/faith-hub-pwa/pull/8), [site #7](https://github.com/r-fsena/faith-hub-site/pull/7). Merge na main não iniciou deploy automático.

As 24 funções foram inicialmente publicadas a partir de `d1abf75930043cf39804042212fc7c3281b0f426` ([CI original](https://github.com/r-fsena/faith-hub-back/actions/runs/49853382699)). A verificação real detectou que as novas rotas `ANY` encaminhavam o preflight à validação de organização/autenticação. A correção no SHA final responde `OPTIONS` com 204 antes dessas validações, mantendo POST/PUT protegidos. Apenas a communityApi recebeu esse segundo pacote, release `FH-EVENTS-PROD-20261216-002-cors-code`. Os manifestos aprovados foram preservados; a verificação final registra a base e a correção separadamente.

## Escopo funcional

- Gestão de lotes com validade e regras de disponibilidade; proteção também no checkout legado quando um lote está pausado, arquivado, encerrado ou usa a janela v2.
- Página pública editável por evento, publicação explícita e link compartilhável em `https://faithhubs.com/e/{igreja}/{evento}`.
- Capa com carrossel de até oito imagens, com navegação manual, teclado e gesto. Vídeo na capa permanece fora desta entrega.
- Identificação do comprador externo pelo Cognito, com confirmação de e-mail e celular obrigatório; não cria vínculo de membro automaticamente.
- Carteira de ingressos, pedidos, transferência e cancelamento com escopo por organização e titularidade.
- Caravanas com compra centralizada e convite para inscrição individual, respeitando as opções e flags do evento.
- Indicadores não contam duas vezes o ingresso substituído por uma transferência concluída; cancelamentos reais continuam contabilizados.

A disponibilidade das vendas pagas depende de configuração financeira separada. Esta release não habilita recebedor, credenciais, cobrança ou repasse automático pelo Asaas. As páginas de eventos existentes não são publicadas automaticamente: o responsável deve revisar e publicar cada página no Studio.

## Ativação e infraestrutura

Foram confirmadas quatro organizações ativas e elegíveis entre oito cadastradas. Foram inseridos somente os 28 registros novos previstos em `tenant_feature_flags`: sete flags por tenant, ambiente `production`, sem campus. As quatro organizações inativas ficaram fora da ativação. Planos, direitos de compra paga e defaults globais foram preservados; nenhuma negativa foi substituída. As sete chaves são `events.commerce_v2`, `events.public_pages`, `events.public_checkout`, `events.page_builder`, `events.hero_carousel`, `events.caravan_sales` e `events.caravan_individual_signup`.

A aplicação ocorreu em transação, com backup do estado anterior e auditoria por organização e global. A confirmação por leitura posterior encontrou os 28 registros, a trilha esperada e os mesmos limites financeiros. Hash da prova de aplicação: `7b274fd760ac835ef2f3573e5b3174b248aed8754fb7e2c91a0bf9f4d7b9cdf8`.

Mudanças de runtime revisadas separadamente do código:

- Timeout da função consolidada de comunidade: 6 para 28 segundos.
- Política dedicada de leitura de mídia somente em `*/events/*/*` no bucket já existente.
- Hosting do site em `WEB_COMPUTE`, pacote `.amplify-hosting`, origens públicas específicas de Eventos e role exclusiva para logs SSR, restrita ao app e à conta.
- Doze rotas aditivas na API atual, direcionadas à integração existente. Rotas públicas/mistas usam autorização no handler; as operações privadas continuam exigindo identidade, tenant e perfil.
- Preservação das 34 regras institucionais; a regra final de fallback passa a excluir `/e` e seus subcaminhos.

Autobuild, criação automática de branches e previews permanecem desligados nos três apps. Não foi executado deploy Serverless completo, criado ambiente isolado nem habilitado reconciliador de pagamentos. As alterações diretas revisadas de Gateway/IAM/hosting devem ser consideradas na reconciliação futura da infraestrutura; não representam adoção automática desses recursos pelo CloudFormation.

## Verificações

- Checkout de release limpo em quatro repositórios, Node 22, instalação pelos lockfiles e controles de dependências.
- Backend final: TypeScript e 426 testes do escopo da release aprovados. Os nove testes de trabalhos locais não relacionados foram preservados fora do pacote; a árvore de desenvolvimento passou em 435 testes. Studio e PWA também tiveram os builds obrigatórios repetidos após a correção de CORS.
- Studio: build e testes de perfis/navegação; PWA: build e 53 testes; site: tipagem, build SSR e 12 testes de hosting.
- Quatorze cenários MySQL em schema temporário no RDS real, incluindo migração idempotente, estoque, transferência, cancelamento, indicadores, carteira e isolamento entre organizações. Schema temporário removido; nenhum pedido ou pagamento sintético criado nas tabelas reais. A proteção adicional do checkout legado foi verificada depois dessa prova por testes de comportamento e TypeScript.
- HTTP: os mesmos vinte endereços públicos retornaram sucesso antes e depois, preservando seus títulos. Os seis arquivos de entrada JavaScript/CSS de Studio e PWA foram servidos corretamente.
- Acesso final: 26 verificações aprovadas, incluindo preflight de quatro caminhos nas três origens autorizadas, rejeição de operações sem autenticação e resposta HTML/404 para página pública inexistente com slug válido. Nenhuma inscrição, conta ou cobrança real de teste foi criada. A validação não inclui compra real autenticada nem pagamento pelo Asaas.
- Conferência AWS independente: 24 funções com código/configuração esperados, 136 rotas anteriores preservadas nas duas APIs, 12 rotas novas identificadas por seus IDs próprios, três frontends com jobs concluídos e prova do SHA real nos logs dos guards. A verificação incluiu a correção pontual de CORS e a preservação de CORS global, permissões e proteções dos apps.

O schema de Eventos já havia sido sincronizado antes desta publicação, conforme [registro da migração](PUBLICACAO_SCHEMA_EVENTOS_2026-12-16.md). Esta etapa não repete a migração nem altera as definições já aplicadas.

## Evidências e reversão

Os manifestos, baseline AWS, planos de runtime/flags, hashes, resultados e diários privados ficam em `.release-evidence/FH-EVENTS-PROD-20261216-001/` no backend original, preservados fora do checkout temporário. Pacotes anteriores das 24 funções e da correção pontual foram preservados com checksum verificado antes das respectivas atualizações. Os ZIPs novos também foram preservados nesse diretório privado.

A contenção preferida remove apenas as flags criadas pela release, mediante o driver de restauração e sua prova de aplicação. Recursos de runtime são revertidos somente quando o estado atual ainda corresponde ao gravado no diário. Rotas são removidas por seus IDs próprios; políticas e role exclusivos podem ser removidos sem reescrever políticas existentes. Frontends seguem PR de reversão, CI e novo manifesto com os guards preservados. Código de Lambda usa os pacotes anteriores verificados e configuração/revisão atual reavaliadas.

Manter o schema aditivo e preservar dados legítimos criados após a publicação. Reversão de código não desfaz inscrições, transferências ou outras gravações. Não restaurar o RDS inteiro para desfazer a interface.
