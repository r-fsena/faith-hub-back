# Eventos — implementação local e preparação de homologação

**Execução:** 15–16/12/2026. **Escopo:** primeira entrega do plano, com compra centralizada de caravanas (modalidade A). **Estado:** código local, sem publicação, migração, ativação de flag ou configuração financeira real.

Este relatório complementa o [plano](PLANO_EVENTOS_LOTES_E_PAGINAS_PUBLICAS_2026-12-15.md) e o [benchmark](BENCHMARK_CARAVANAS_TICKETEIRAS_BRASIL_2026-12-15.md). Testes sintéticos e builds não comprovam homologação do provedor, schema implantado ou disponibilidade em produção.

> Registro histórico da primeira entrega. Para o estado atual, incluindo carrossel e modalidade B implementados em 16/12, consultar o [relatório do incremento](RELATORIO_CARROSSEL_E_CARAVANAS_2026-12-16.md).

## Decisões financeiras confirmadas pelo usuário

- O Faith Hubs centraliza o recebimento dos ingressos.
- A plataforma absorve as tarifas do gateway. Não há segunda dedução da tarifa bancária sobre o líquido da igreja nem acréscimo automático ao comprador.
- A igreja paga um percentual fixo, configurável por ambiente na área Master pelo SUPERADMIN. Nenhum percentual comercial foi escolhido ou aplicado nesta implementação.
- A base é o valor efetivamente vendido, após o desconto da caravana. Valores e rateios são em centavos, com reconciliação por item.
- Cada pedido congela a revisão da política, o percentual, a comissão e o líquido. Alterar a configuração não recalcula o histórico.
- Líquido calculado, pagamento confirmado e repasse bancário são estados diferentes. O livro foi implementado; transferência bancária automática e periodicidade de repasse não fazem parte desta entrega. O acompanhamento de repasse permanece manual.

## Entregas no código

| Área | Resultado local |
| --- | --- |
| Studio | Workspace por evento com Informações, Ingressos e lotes, Página pública, Inscrições e Portaria. |
| Lotes | Datas, fuso identificado, janelas revisadas em UTC com fim exclusivo; legado inclusivo preservado até revisão explícita. Categoria, sequência, pausa, arquivamento e reabertura auditada. |
| Automação | Sequência por categoria com validade/esgotamento confirmado. Reservas não encerram definitivamente o lote; devolução não reabre lote encerrado. Lotes legados sem categoria continuam manuais. |
| Compra | API versionada de ofertas/pedidos, preço e informações congelados, reserva integral de N vagas, chave idempotente e limites de comprador/evento. |
| Caravanas A | Responsável verificado, escolha/criação de grupo, participantes distintos sem conta obrigatória para todos, um pedido central e N ingressos. Painel privado com totais e entradas individuais. |
| Identidade | Comprador externo com identidade Cognito verificada, sem criar membro pastoral ou perfil administrativo. Conta da LP tem fluxo próprio. |
| Pix | Adaptador Asaas para receptor central dedicado, QR de valor definido/uso único/expiração, webhook autenticado e conciliação. Configuração ausente bloqueia novas vendas pagas antes da reserva. |
| Financeiro | Política Master com revisão concorrente, auditoria e ativação inicialmente falsa. Snapshots por pedido/item, comissão, líquido, estornos e retenção para revisão. |
| Cancelamento | Solicitação por participante, aprovação financeira e confirmação do estorno separadas. Somente os itens envolvidos são tratados; o grupo não precisa ser cancelado integralmente. |
| Transferência | Convite para e-mail verificado; aceite troca o ingresso físico, cancela o identificador/QR anterior e restringe o novo ao titular autorizado. Comprador original conserva o recibo. |
| LP | Rota `/e/{igreja}/{evento}`, layout próprio, blocos de texto/imagem/vídeo/programação/galeria/FAQ, ofertas reais, cadastro, compra e carteira. Sem shell comercial da contratação SaaS. |
| Editor | Modelo padrão, prévia desktop/celular, rascunho, publicação, despublicação, histórico, restauração e proteção contra edição concorrente. |
| Mídias | Upload com organização/evento, extensão/MIME/tamanho, contrato `fileUrl/publicUrl` corrigido e validação do objeto antes da publicação. Vídeos somente de provedores permitidos; sem HTML ou scripts arbitrários. |
| Compartilhamento | Runtime Node/SSR implementado para gerar HTML e metadados por evento sem deploy por publicação de conteúdo. Hosting/roteamento ainda não implantados. |
| PWA | Compra unificada por flag, carteira com ingressos reais e confirmados, contexto de tenant/identidade segregado. Removida fabricação de identificadores/QR. |
| Atendimento | Histórico do comprador continua acessível com novas vendas desligadas e página despublicada. Studio oferece histórico restrito quando `events.commerce_v2` é desligada. |

### Compatibilidade e limites explícitos

- A modalidade B, com convite de adesão e cada integrante pagando seu próprio pedido, continua como **fase 5 subsequente**, desativada. Não está implementada ou disponível nesta entrega.
- Compra por caravana não inclui transporte, hospedagem, assentos de ônibus, CSV ou nomeação após pagamento. O cadastro inicial dos participantes é manual, com rascunho recuperável.
- Cartão, cupons genéricos, domínio próprio e construtor livre continuam fora da primeira entrega.
- O endpoint legado aceita compra gratuita singular autenticada. Venda paga sem cobrança real passa a ser recusada; não cria mais `PENDING` sem suporte financeiro. Cliente antigo pago deve atualizar para a API versionada. O checkout anônimo `GUEST` não recebe novas compras.
- Desligar o módulo completo `events.module_enabled` ainda oculta sua entrada original no Studio/PWA. A área segura da LP e as rotas privadas de compras existentes preservam recuperação; a interface de histórico do Studio cobre desligamento do rollout `events.commerce_v2`.
- O ambiente `production` é o fallback do servidor, inclusive nos stages legados `dev/prod`. Cabeçalhos ou parâmetros enviados pelo cliente não escolhem o ambiente financeiro.

## Código principal

| Repositório | Arquivos |
| --- | --- |
| Backend | `src/functions/events.ts`, `tickets.ts`, `eventCommerce.ts`, `eventPages.ts`, `eventPlatform.ts`; `src/services/eventCommerceService.ts`, `eventCommercePayments.ts`, `eventSettlementService.ts`, `eventPageService.ts`, `eventPageMedia.ts`, `eventFeatureService.ts`; contratos em `src/config/event*.ts`. |
| Studio | `src/modules/event-studio/`, integração em `Events.tsx` e configuração Master em `OrganizationSelector.tsx`. |
| PWA | `src/event-commerce/`, integração em `src/pages/Events.tsx`. |
| Site | `src/event-commerce/`, `src/pages/PublicEventPage.tsx`, `event-server.mjs`, `event-runtime.config.json`, SSR em `src/entry-server.tsx`. |

Prévias verificadas em celular, com dados e ingressos fictícios de teste: [caravana](assets/eventos-20261215/caravana-mobile.png) e [recuperação após despublicação](assets/eventos-20261215/recuperacao-mobile.png). Não são capturas de produção.

## Flags, schema e infraestrutura preparados

Novas flags de rollout, todas falsas por padrão: `events.commerce_v2`, `events.lot_auto_transition`, `events.public_pages`, `events.public_checkout`, `events.page_builder`, `events.caravan_sales`, `events.caravan_individual_signup`.

São opções dentro do módulo contratado, sem alteração de preços de plano ou concessão de Eventos a um contrato que não o inclua. Backend valida dependências; ocultar botões não é a única proteção. A flag de adesão individual permanece falsa.

`migrate_event_commerce.cjs` apenas imprime o plano quando executado sem operação. Não carrega credenciais nem conecta ao banco nesse modo. Prepara colunas aditivas e 11 tabelas para pedidos, compradores, grupos, pagamentos, páginas, versões e liquidação. Mantém datas legadas/histórico e não cria receptor ou percentual. `--apply` exige alvo explícito e registro de autorização. DDL MySQL tem commits implícitos; as adições são retomáveis, não uma promessa de rollback transacional do schema.

`serverless.yml` e o roteador consolidado registram as novas rotas. Há definição de worker agendado, **desativado**, com uma organização explicitamente configurada por execução. Não houve criação de rota, Lambda, job, IAM ou outro recurso real. Não executar deploy Serverless completo para sincronizar esta entrega.

### Configuração financeira para homologação

1. Configurar receptor em `event_payment_receivers`, `organization_id='global'`, `ownership_type='PLATFORM_CENTRAL'`, `provider='ASAAS'`, conta e segredo dedicados a Eventos. O registro nasce desativado e não é semeado automaticamente.
2. Segredo: `purpose='EVENT_TICKETS'`, `organization_id='global'`, `account_id`, `api_key`, `pix_address_key`, `webhook_secret` e `environment='sandbox'|'production'`. Não há fallback para credenciais SaaS. Permissão IAM deve se limitar ao ARN revisado.
3. Configurar percentual e ativação pela área Master → Assinaturas & Faturamento → Recebimento de eventos. `platform_fee_bps` usa pontos-base: 525 representa 5,25%; o número é somente exemplo de teste.
4. Webhook único: `POST /event-payments/webhook/{receiverId}`, com `asaas-access-token`. Depois de autenticar, a referência do corpo é apenas candidata: pedido/tenant/QR/receptor são correlacionados e a API do provedor confirma estado e valor. Outros domínios de cobrança retornam ignorado sem alterar pedidos.
5. Preparar worker por tenant explícito, retries, alarme e acompanhamento de exceções antes da ativação paga. O export `scheduledEventCommerceReconciliation({ organization_id })` concilia até 50 pedidos por chamada, para de iniciar novas ordens após 60 segundos, rotaciona também os casos com falha e registra contagens sem dados pessoais. Tempo de execução, retries e alarmes ainda precisam ser validados no ambiente isolado.

Expiração não libera vaga só pelo contador do navegador: exige cancelamento confirmado do QR e nova consulta ao provedor sem pagamento. Falha de rede retém a reserva. Timeout ao criar QR sem identificador conhecido exige revisão, sem repetir criação automaticamente. Pagamento após liberação, estorno externo sem item correspondente ou divergência financeira coloca o pedido/líquido em revisão, sem adivinhar ingressos nem vender acima da capacidade.

## Validação e próximos gates

Resultados consolidados em [VALIDACAO_EVENTOS_2026-12-15.json](VALIDACAO_EVENTOS_2026-12-15.json). Foram usados dados sintéticos e fixtures locais; nenhuma compra, conta, membro, cobrança ou configuração real foi criada.

As verificações incluem tipagem backend, suíte backend completa, builds Studio/PWA/site, testes PWA, SSR com servidor HTTP local e navegador isolado nos fluxos de compra coletiva, retry/reload, confirmação, cancelamento, transferência/posse, cadastro, histórico, perfis, mobile e publicação da página.

Antes de publicar/ativar pago, ainda são necessários:

- MySQL real isolado: executar a migração revisada e testar concorrência, collation, triggers e compatibilidade do schema. Não há daemon MySQL/Docker disponível nesta máquina; os testes de domínio usam executor transacional sintético.
- Asaas sandbox com receptor central: comprovar propagação de `externalReference` e `pixQrCodeId`, valor fixo, uso único, expiração, cancelamento, webhook e estorno parcial real. O adaptador foi verificado contra documentação/contratos, sem chamadas financeiras reais.
- Configurar o receptor, segredo, percentual efetivo, observabilidade e worker. Política de recebimento e flags permanecem desativadas.
- Encaminhar `/e/*` ao runtime SSR; o Amplify atual é estático. Ver [runtime público](../../faith-hub-site/docs/EVENTOS_RUNTIME_PUBLICO.md).
- Seguir o [fluxo formal de publicação](FLUXO_IMPLEMENTACAO_E_PUBLICACAO.md), com SHAs completos de checkouts limpos, manifesto, gates, autorização e reversão específicas para schema/backend/Studio/PWA/site/runtime.

Contenção: desligar novas compras/LP/automação, mantendo confirmação e conciliação das cobranças existentes e atendimento. Não remover tabelas, apagar pedidos, interromper webhooks nem recalcular percentuais históricos como reversão.

## Referências do adaptador

Fontes oficiais consultadas em 15/12/2026: [QR estático](https://docs.asaas.com/reference/criar-qrcode-estatico.md), [remoção do QR](https://docs.asaas.com/reference/deletar-qrcode-estatico.md), [consulta de cobranças](https://docs.asaas.com/reference/listar-cobrancas.md), [estorno](https://docs.asaas.com/reference/estornar-cobranca.md). A escolha do QR estático com valor definido, uso único e expiração evita pressupor uma validade curta que o QR dinâmico não oferece. A cobrança financeira é criada pelo provedor quando o QR estático recebe o pagamento; o pedido/reserva já existe no Faith Hubs.
