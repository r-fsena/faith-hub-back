# Asaas em Eventos — implementação dos itens 1 a 5

**Data:** 26/12/2026. **Estado:** implementação local validada, aguardando homologação externa e preparação formal de publicação. **Publicação e ativação:** não realizadas nesta fase.

Este relatório registra o caminho implementado para credenciar novos recebedores, definir o destino financeiro dos eventos, emitir cobranças Pix com split e conciliar seus resultados. Código e testes locais não comprovam habilitação da conta Faith Hubs, aprovação de igrejas pelo Asaas, movimentação real ou disponibilidade em produção.

Não foram aplicadas migrações em produção, abertas subcontas reais, emitidas cobranças reais, consultadas contas autenticadas do Asaas ou executadas transferências. Não houve alteração de flags, segredos, IAM ou agendamentos em serviços reais por esta implementação. As novas flags e os novos agendamentos são definidos com padrão desligado; isso não constitui uma consulta ao estado atual de todos os ambientes.

O documento complementa a [primeira etapa de recebedores](IMPLEMENTACAO_RECEBEDORES_EVENTOS_2026-12-26.md) e a [análise de negócio sobre split e subcontas](ASAAS_SPLIT_SUBCONTAS_REGRAS_NEGOCIO_2026-12-26.md). As limitações históricas da primeira etapa são ampliadas pelo código desta fase; seu registro de publicação continua independente.

## 1. Escopo e decisões preservadas

| Tema | Decisão aplicada nesta fase |
| --- | --- |
| Modalidade | Somente cobrança Pix. Cartão, boleto e parcelamento não integram esta entrega. |
| Titularidade | A cobrança do novo fluxo pertence à subconta do recebedor credenciado; a remuneração da plataforma é destinada à carteira Faith Hubs configurada no servidor. |
| Responsabilidade | Preservada a decisão do usuário de que o Faith Hubs responde pela plataforma, contratações, comissões e condução de reversões. Isso precisa ser refletido nas condições aprovadas pelo provedor. |
| Comissão | Percentual configurável no ambiente, calculado sobre a venda após descontos, com tarifas economicamente absorvidas pelo Faith Hubs. Nenhum percentual de exemplo vira política comercial automaticamente. |
| Matriz e unidades | Campus é uma unidade operacional, não uma subconta automática nem prova de filial jurídica. O recebedor precisa ser explicitamente cadastrado e vinculado. |
| Isolamento | Organização, ambiente e unidade fazem parte da autorização e da resolução financeira. O navegador não escolhe carteira, chave de API ou conta emissora por campos livres. |
| Configuração histórica | O catálogo da fase é separado dos catálogos de migrações anteriores para preservar seus contratos e checksums. |

## 2. Item 1 — credenciamento de novos recebedores e acompanhamento cadastral

O cadastro interno da primeira etapa continua sendo a origem do titular. Após seu envio para revisão interna, o Studio permite informar o perfil necessário ao credenciamento: nome legal, e-mail, telefone celular, renda/receita informada, tipo de pessoa jurídica e endereço. O tipo associação é contemplado. O CNPJ vem do cadastro interno no servidor; o formulário não recebe uma segunda identidade fiscal livre para a abertura da conta.

O fluxo possui etapas distintas:

1. Salvar e enviar o cadastro interno do titular.
2. Informar o perfil de credenciamento e registrar a atestação de autorização do operador.
3. Solicitar a criação da nova subconta, se o servidor indicar `can_provision=true`.
4. Consultar o andamento cadastral e acessar os links documentais retornados pelo Asaas.
5. Habilitar novas cobranças somente quando a elegibilidade calculada no servidor estiver satisfeita.

Os estados locais `NOT_PROVISIONED`, `PROVISIONING`, `PROVISIONING_UNCERTAIN` e `PROVISIONED` descrevem o andamento da integração. `PROVISIONED` significa que a conta foi criada e registrada; não significa documentação aprovada, cobrança liberada, saldo disponível ou recebimento bancário ativo.

A elegibilidade para novas cobranças exige cadastro interno enviado, revisões compatíveis, sincronização bem-sucedida sem erro pendente, os quatro estados cadastrais aprovados — geral, comercial, documental e bancário — e confirmação de que os dados comerciais não expiraram. Campo de expiração desconhecido não é tratado como aprovação. A interface mostra atualização cadastral necessária quando a expiração é identificada.

O `POST /accounts` desta fase não envia o banco salvo no cadastro interno da primeira etapa. O cadastro desse destino no Faith Hubs não configura uma conta externa/principal no Asaas. Como a elegibilidade exige `bankAccountInfo=APPROVED`, o recebedor pode continuar impedido de emitir cobranças até a regularização pelo procedimento correto no provedor. Esse caminho depende de operação e homologação específicas, relacionadas ao item 6; não é resolvido pela simples aprovação do formulário interno.

O registro durável da tentativa precede a chamada de criação. Uma resposta incerta não libera uma segunda criação automática; o operador vê a pendência para tratamento, evitando presumir que um timeout significa conta inexistente. Há controle de revisão e verificação de atualização concorrente para impedir que respostas atrasadas sobrescrevam uma situação mais recente.

Documentos são apresentados por links de onboarding HTTPS do Asaas, com filtragem de domínio e expiração. A consulta respeita a espera inicial de 15 segundos após a criação. Não há upload documental próprio nesta fase. Perfil e credenciais ficam cifrados; a API de consulta devolve metadados, estados e pendências, sem devolver o perfil completo, chave de API ou segredo do webhook ao navegador.

**Proteção contra edição após início do credenciamento:** quando qualquer flag desta fase está ativa, o servidor impede substituir o cadastro interno de um recebedor nos estados `PROVISIONING`, `PROVISIONING_UNCERTAIN` ou `PROVISIONED`, retornando `409 RECIPIENT_ONBOARDING_LOCKED`. A interface diferencia esse caso de conflito comum de revisão, informa a necessidade de atualização assistida e descarta os dados digitados no formulário de edição. Os dados persistidos são preservados. Essa guarda evita que uma edição local deixe o recebedor credenciado sem revisão compatível, já que não há atualização automática da conta no provedor.

**Limites desta etapa:** o fluxo abre contas novas. Não anexa contas Asaas preexistentes, não implementa mutação dos dados da subconta após o provisionamento e não executa confirmação anual de dados comerciais. Detectar expiração e bloquear novas cobranças não equivale a oferecer a rotina de renovação. Alterações ainda permitidas antes do início do credenciamento precisam de perfil/revisões compatíveis antes da criação. Depois desse início, a atualização requer procedimento assistido específico; não há revalidação automática de uma alteração cadastral nesta fase. Casos incertos também exigem procedimento operacional, ainda a homologar.

Principais arquivos: `src/config/eventRecipientOnboarding.ts`, `src/services/eventAsaasClient.ts`, `src/services/eventRecipientOnboardingService.ts`, `src/services/eventRecipientOnboardingRepository.ts` e `src/services/eventRecipientRefreshService.ts`.

## 3. Item 2 — vínculo financeiro por organização, unidade e evento

O vínculo é resolvido na ordem **evento → campus → organização**. Um vínculo específico prevalece sobre o herdado. A seleção de um recebedor só é aceita quando pertence à organização/ambiente corretos, é compatível com a unidade e está elegível segundo o servidor.

O Studio apresenta o vínculo efetivo, sua origem e a possibilidade de criar uma definição específica ou restaurar a herança. A aba financeira do evento exige evento salvo, contexto de unidade consistente, perfil financeiro permitido e flag correspondente. Operador limitado a unidades não recebe acesso financeiro abrangente por selecionar “todas”; deve selecionar um contexto autorizado.

As alterações exigem revisão esperada e atestação, com conflito `409` em concorrência. A revisão da cadeia de herança é conferida novamente na transação que grava o pedido. Mudança de vínculo, destinatário ou revisão cadastral entre a preparação e a reserva impede continuar com uma seleção obsoleta. Alteração e auditoria financeira são atômicas: falha de auditoria provoca rollback.

O pedido congela o vínculo e suas revisões, a conta emissora, as carteiras, a política de comissão e os valores relevantes. Uma troca de recebedor vale para novas intenções e não redireciona cobranças de pedidos anteriores. A conciliação usa a emissora original; não substitui silenciosamente por outra conta atual.

Principais arquivos: `src/services/eventFinancialBindingService.ts`, `src/services/eventSplitCommerceService.ts` e `src/functions/eventFinance.ts`.

## 4. Item 3 — cobrança Pix com split e regra de cálculo

O novo adaptador usa cobrança avulsa `PIX` no Asaas, identificada localmente como `CHARGE_PIX`. O ID persistido e conciliado é o da cobrança. O adaptador Pix estático legado continua identificado separadamente como `STATIC_PIX`.

O comprador precisa fornecer CPF válido, nome e e-mail. O cliente Asaas é localizado ou criado na conta emissora correta com referência própria da operação. O cliente da assinatura SaaS não é reutilizado em outra conta por suposição. Os avisos automáticos do cliente criado nesse fluxo são desabilitados no provedor; isso não implementa uma nova comunicação do Faith Hubs ao comprador ou ao participante.

As ofertas informam `buyer_document_required`. PWA e página pública exibem CPF do comprador somente na compra paga que o exige, validam os dígitos verificadores antes do envio e não pedem documentos de todos os participantes. O documento não entra no rascunho comum. Uma intenção de pagamento com resposta incerta conserva o corpo original para repetição idempotente; a troca de organização, evento, comprador ou convite reinicia o formulário. Juros e multa são enviados explicitamente zerados à cobrança para não herdar configurações globais da emissora.

A regra econômica implementada, em centavos, é:

| Símbolo | Significado |
| --- | --- |
| `G` | Valor bruto da venda após descontos. |
| `C` | Comissão comercial da plataforma, obtida da política congelada do pedido. |
| `T` | Tarifa Pix cotada para a conta emissora e posteriormente conferida. |
| `G − C` | Valor devido ao organizador segundo a política comercial. |
| `C − T` | Valor fixo do split destinado à plataforma. |

A cobrança é emitida na subconta do organizador. O Asaas deduz sua tarifa; o remanescente após o split mantém a equivalência econômica esperada de `G − C` para o organizador. O código não aplica cegamente o percentual comercial ao valor líquido do provedor. Se `C − T` for negativo, a operação é bloqueada: esta fase não implementa subsídio ou complemento por transferência. Se a parcela da plataforma for zero, não é enviado um split artificial de valor zero.

O adaptador consulta as tarifas Pix da emissora e trata os formatos explicitamente suportados, incluindo franquia, desconto vigente e limites aplicáveis. Modelo de tarifa desconhecido, informação insuficiente ou composição não suportada exige revisão. Antes de expor o QR, a cobrança é relida e são conferidos valor, referência, emissora, tarifa e distribuição. Divergência tenta cancelar a cobrança ainda não paga; resultado incerto permanece para conciliação.

Os efeitos externos ocorrem após a intenção financeira durável, sem manter a transação de reserva aberta durante a chamada de rede. Não há retentativa implícita de mutações. Após timeout, a recuperação busca a cobrança pela correlação congelada e exige resultado inequívoco; não cria uma segunda cobrança apenas porque o retorno anterior se perdeu.

Principais arquivos: `src/services/eventSplitPayments.ts`, `src/services/eventSplitCommerceService.ts`, `src/services/eventCommercePayments.ts`, `src/services/eventSettlementService.ts` e `src/services/eventCommerceService.ts`.

## 5. Item 4 — reserva, expiração e emissão dos ingressos

Cobrança criada ou pendente não emite ingresso pago. A confirmação passa pela consulta autoritativa e pela correlação com o pedido, respeitando estoque, lote e reservas de compras individuais ou caravanas.

O prazo local da reserva não é apresentado como se fosse uma configuração de validade de QR automaticamente garantida pelo Asaas. Ao vencer a reserva de uma cobrança dinâmica, o sistema precisa confirmar o cancelamento/exclusão da cobrança não paga antes de liberar as vagas. Falha de comunicação, exclusão incerta ou cobrança ainda pagável preserva a reserva para conciliação. Isso pode reter vagas além do prazo exibido, e requer acompanhamento operacional.

Se o pagamento ocorrer durante a tentativa de cancelamento, a confirmação utiliza a reserva ainda mantida. Se chegar após uma reserva já expirada e liberada, o pedido segue para `PAID_NEEDS_REVIEW`, sem tomar a vaga de outra pessoa ou emitir ingresso automaticamente. A liberação de capacidade é idempotente.

Pagamento válido de pedido ainda coberto pela reserva mantém a emissão do ingresso mesmo quando a distribuição financeira precisa de revisão; nesse caso a liquidação contábil é retida para análise. Ingresso válido, confirmação da cobrança, conclusão do split e crédito no banco são estados distintos. Respostas atrasadas `PENDING` não regridem uma cobrança recebida ou estornada; um estorno efetivo continua sendo processado como tal.

Principais arquivos: `src/services/eventCommerceService.ts`, `src/services/eventCommercePayments.ts`, `src/services/eventSettlementService.ts` e `tests/event-commerce-core.test.cjs`.

## 6. Item 5 — webhook durável e conciliação assíncrona

A rota específica de recebedor autentica o token e vincula organização, ambiente, recebedor e emissora antes de aceitar a notificação. Há limitação de requisições. O corpo do webhook é um sinal para conciliação; não é fonte suficiente para aprovar pagamento ou cadastro.

As notificações de pagamento aceitas são persistidas antes da confirmação de recebimento. A inbox controla duplicidades, conflito de um mesmo ID com conteúdo diferente, tentativas, agendamento da próxima tentativa e posse temporária de processamento. Falhas recuperáveis podem ser reprocessadas; inconsistências seguem para revisão. A confirmação financeira usa nova consulta ao provedor e valida a correlação com o pedido congelado.

A recuperação de uma cobrança apenas consulta o provedor; sua identidade e os fatos financeiros são aplicados sob bloqueio do pedido. O prazo do processador é verificado também dentro da transação e antes do commit: expiração provoca rollback dos efeitos locais. Observações antigas não apagam custo conhecido nem fazem recebimentos ou estornos em andamento regredirem para pendente.

Eventos cadastrais também entram em fila durável e provocam atualização autoritativa dos estados da subconta. A fila usa controle de concorrência e limite de tentativas. Situações sem resolução automática não se convertem em aprovação local.

Os estados de cada split são registrados separadamente, incluindo valores observados, motivo e disponibilidade conhecida/desconhecida. Conclusão do pagamento não é tratada como comprovante de crédito em banco externo. Há auditoria das transições financeiras, sem registrar segredos ou o perfil completo nos detalhes.

O worker recebe explicitamente uma organização e o tipo de trabalho: `ACCOUNTS`, `PAYMENTS` ou `ORDERS`. Não há rota pública de manutenção. O processamento de obrigações já criadas não depende de manter as flags de novas vendas ligadas; desligar a venda não pode abandonar cobranças existentes.

Principais arquivos: `src/config/eventPaymentInbox.ts`, `src/services/eventPaymentInboxService.ts`, `src/services/eventFinancialReconciliation.ts`, `src/services/eventRecipientRefreshService.ts`, `src/functions/eventFinancialWorker.ts` e `src/functions/eventCommerce.ts`.

## 7. API e Studio

| Operação | Contrato implementado |
| --- | --- |
| Consultar credenciamento | `GET /event-recipients/{id}/onboarding` |
| Salvar perfil antes do provisionamento | `PUT /event-recipients/{id}/onboarding` |
| Solicitar nova subconta | `POST /event-recipients/{id}/provision` |
| Sincronizar situação | `POST /event-recipients/{id}/sync` |
| Consultar vínculo e recebedores permitidos | `GET /event-finance/bindings` |
| Salvar vínculo ou restaurar herança | `PUT /event-finance/bindings` |
| Receber notificação da subconta | `POST /event-payments/recipients/{organizationId}/{recipientId}/webhook` |

As rotas privadas exigem autenticação, tenant e perfis financeiros explícitos: `SUPERADMIN`, `PASTOR`, `ADMIN` e `TREASURER`. Os seletores de organização e unidade são confrontados entre contexto e solicitação. O papel recebido da sessão é preservado; acesso abrangente não promove o operador a SUPERADMIN.

No Studio, os componentes ficam em `faith-hub-web/src/modules/event-studio/`: `EventReceiverSettings.tsx`, `EventOnboardingProfileForm.tsx`, `EventRecipientOnboarding.tsx`, `EventFinancialBindingSettings.tsx`, `EventWorkspace.tsx` e `eventFinanceClient.ts`. Há apresentação de pendências, estados independentes, conflito de revisão e comportamento responsivo. O aviso de que novas vendas com split aguardam liberação não bloqueia a preparação do vínculo financeiro.

## 8. Flags, configuração e agendamentos

O catálogo novo está em `src/config/eventSplitFeatures.ts`. Nenhuma destas flags é ativada pela importação do código ou pela geração do plano:

| Flag nova | Uso |
| --- | --- |
| `events.recipient_onboarding` | Perfil, solicitação de subconta e acompanhamento cadastral. |
| `events.financial_bindings` | Definição do recebedor por organização, campus e evento. |
| `events.split_payments` | Novo caminho de cobrança Pix com split. |
| `events.payment_inbox` | Habilitação necessária para novas vendas do fluxo com inbox durável. |

Também se aplicam as flags existentes de módulo, cadastro interno e venda paga. Para novas vendas no caminho split, `events.split_payments`, `events.financial_bindings` e `events.payment_inbox` precisam estar habilitadas de forma coerente. Habilitar apenas vínculo ou split bloqueia novas cobranças desse caminho; não provoca fallback silencioso para outra emissora.

**Com todas as novas flags desligadas, o caminho central legado permanece sujeito às suas flags e configurações existentes.** Isso não é um bloqueio geral das vendas pagas. Para interromper novas vendas pagas, o controle é `events.paid_ticketing`, no escopo pretendido. Pedidos e obrigações anteriores continuam exigindo conciliação.

O carregador financeiro usa segredo dedicado de Eventos em `EVENT_COMMERCE_GATEWAY_SECRET_ARN`, com propósito, ambiente, IDs da principal, referência de aprovação e permissões operacionais explícitas, inclusive `onboarding_enabled` e `split_enabled`. O segredo da assinatura SaaS não é usado como substituto. Os dados cifrados dos recebedores dependem de `EVENT_RECEIVER_DATA_SECRET_ARN` e da retenção das chaves anteriores durante rotação. Não há valores de segredos neste relatório.

Em `serverless.yml`, os três agendamentos de `eventFinancialWorker` são definidos a cada minuto, por tipo de trabalho, mas `eventFinancialReconciliationEnabled` tem padrão `false` e `eventFinancialReconciliationOrganizationId` tem padrão vazio. O reconciliador de comércio existente também mantém os parâmetros `eventCommerceReconciliationEnabled=false` e organização vazia como padrão. Não foi habilitado nenhum desses agendamentos na AWS nesta fase. O desenho atende a um piloto com um único `organization_id` explicitamente configurado por conjunto de parâmetros; não há dispatcher global entre tenants. Definir esse alvo não implanta automaticamente uma agenda para todas as organizações.

## 9. Migração aditiva — somente plano nesta fase

O script `migrate_event_split_core.cjs` define a migração `20261226_002_event_split_core`, que exige previamente `20261226_001_event_receiver_registry`. A fase 002 não substitui nem aplica automaticamente a fase 001.

O plano adiciona seis tabelas:

- `event_recipient_onboarding`: perfil cifrado, credenciais e situação cadastral da nova subconta.
- `event_recipient_refresh_events`: fila de atualização cadastral.
- `event_financial_bindings`: vínculos e revisões por escopo.
- `event_order_financials`: intenção e retrato financeiro congelado do pedido.
- `event_payment_inbox`: notificações duráveis e controle de processamento.
- `event_payment_split_states`: situação observada de cada split.

Há uma coluna adicional: `event_orders.payment_flow`, com padrão `STATIC_PIX`, preservando a identificação do fluxo dos registros existentes. As novas flags entram no plano com valor inicial desligado. A migração não abre contas, não cria pagamentos e não habilita agendas.

Sem argumentos, ou com `--plan`, o script imprime apenas o plano, sem carregar ambiente, conectar ao banco ou acessar provedor. A aplicação tem guardas explícitos de alvo, referência de autorização, pré-requisito, lock e checksum. **Não foi executada a aplicação em produção.** Um plano gerado e testes com banco simulado não comprovam execução DDL/MySQL real. DDL pode ter efeito parcial e commit próprio; lock, impacto, backup e recuperação precisam ser avaliados antes da aplicação.

O schema é aditivo e deve ser preservado na contenção inicial. Não se propõe apagar tabelas, pedidos, credenciais ou auditoria como rollback automático.

## 10. Limites e trabalho fora desta entrega

- **Item 6 — retirada bancária:** não foram implementadas solicitações de transferência para conta externa, agenda de repasse, validação operacional de saldo/reserva, retirada automática ou conciliação bancária. `payouts_enabled` continua `false`. O banco salvo no cadastro interno não foi configurado como conta principal de retirada no Asaas.
- **Item 7 — reversões financeiras completas do split:** não há execução de estorno com distribuição, compensação da comissão, custeio de tarifas e tratamento completo de saldo insuficiente. A solicitação operacional pode ser preservada, mas a aprovação de estorno de item pago por `CHARGE_PIX` é bloqueada com `SPLIT_REFUND_REQUIRES_REVIEW`; não aciona o adaptador legado como alternativa. Notificações e consultas podem reconhecer estorno ocorrido no provedor, sem que isso constitua a rotina de solicitação e aprovação ainda pendente.
- Contas preexistentes, alteração cadastral após provisionamento e confirmação anual não estão cobertas, conforme o item 1.
- A interface não oferece uma central completa de resolução/reprocessamento de todos os casos em revisão. Filas e estados técnicos precisam de procedimento operacional, monitoramento e tratamento de exceções antes da operação real.
- Não houve homologação de MySQL real, Secrets Manager/IAM, API Gateway, EventBridge, entrega real de webhook, limites comerciais, documentos ou tarifas efetivas do Asaas.

Esses limites impedem descrever a solução como “100% funcional em produção”. A existência do caminho de cobrança não encerra as obrigações de suporte a uma venda real, principalmente devolução, regularização cadastral e destino bancário.

## 11. Pré-requisitos de homologação e publicação

1. Concluir os gates locais e registrar os resultados finais abaixo sobre a mesma versão candidata. Revisar isolamento, auditoria, concorrência e tratamento das operações incertas.
2. Cumprir o [fluxo formal de implementação e publicação](FLUXO_IMPLEMENTACAO_E_PUBLICACAO.md), incluindo manifesto, SHA completo, checkout limpo, impacto, autorização específica e reversão. Merge ou push não autoriza deploy.
3. Preservar o registro do [incidente de dependências de 12/11](DEPENDENCIAS_E_RESPOSTA_INCIDENTE_2026-11-12.md) e a confirmação de conclusão fornecida pelo proprietário em 17/11/2026. Essa confirmação já está registrada; esta implementação não realizou nem auditou a avaliação da máquina ou a rotação. Uma publicação futura continua sujeita aos demais gates formais.
4. Definir um ambiente de homologação efetivamente isolado. Os stages legados `dev` e `prod` usam infraestrutura real de produção e não podem ser tratados como Sandbox pelo nome. Credenciais Sandbox, sozinhas, não isolam o banco ou a infraestrutura.
5. Confirmar com o Asaas o enquadramento do arranjo, habilitação de split, criação de subcontas de igrejas/associações, permissões mínimas e controles de acesso exigidos. Registrar instrumentos de representação e aprovação operacional; a atestação no Studio não substitui os documentos exigidos.
6. Planejar e autorizar separadamente as migrações 001/002, os segredos dedicados, IAM e componentes de infraestrutura. Conferir pré-requisitos, checksum, backup, estratégia para DDL parcial e contenção. Não alterar checksums históricos para facilitar a aplicação.
7. Homologar criação e incerteza de subconta, aprovação/recusa documental, expiração cadastral, tarifas e arredondamentos, comissão insuficiente, mudança concorrente de vínculo, compra individual/caravana, pagamento pendente, timeout, cancelamento, pagamento tardio, duplicidade/conflito de webhook e recuperação de worker.
8. Conferir os valores da cobrança e de cada split no provedor, a titularidade de emissora/destinatário e a manutenção dos pedidos antigos após troca de configuração. Evidência de teste simulado não substitui essa conferência.
9. Fechar os procedimentos operacionais para revisão manual, cobrança incerta, vagas retidas, falha de fila e conta expirada, além das lacunas de estorno/retirada necessárias ao lançamento comercial pretendido. Definir responsáveis, alertas e prazos de tratamento.
10. Autorizar um piloto por organização/unidade, com sequência coerente de flags e agendas, monitoramento e contenção. Manter conciliação das obrigações existentes ao suspender novas vendas; se for necessário parar toda venda paga, usar `events.paid_ticketing` no escopo correto. Não desligar todas as flags novas esperando que isso bloqueie o caminho legado.

## 12. Validação local e registro final da integração

Os gates finais passaram sobre as fontes locais consolidadas. A [evidência estruturada](VALIDACAO_ASAAS_EVENTOS_ITENS_1_A_5_2026-12-26.json) registra resultados, checksum da migração e hashes SHA-256 de 42 arquivos da implementação. São arquivos de uma árvore local não commitada; esses hashes não constituem manifesto de release nem SHA publicado.

| Verificação | Resultado final |
| --- | --- |
| Backend `npx tsc --noEmit` | Aprovado. |
| Backend `npm test` | **544/544 aprovados**, sem falhas, cancelados ou ignorados. Inclui onboarding, revisão cadastral, vínculos, split, reserva, expiração, inbox, autorização HTTP, prazo transacional e migração. |
| Studio `npm run build` | Aprovado, incluindo checagem de tipos. |
| Studio testes de finanças, criação de eventos e simulação | **16/16 aprovados**. |
| Studio navegador financeiro | **11 grupos aprovados**, incluindo permissões, troca de escopo, privacidade, concorrência, credenciamento incerto, bloqueio de edição após credenciamento e largura de 360 px. |
| Studio navegador do cadastro interno | **8 grupos de regressão aprovados** na frente de recebedores. |
| PWA `npm run build` | Aprovado, incluindo checagem de tipos e **56/56 testes**. |
| Site público `npm run typecheck` e `npm run build` | Aprovados: cliente, SSR e pré-renderização local. |
| CPF do comprador | **3/3 testes por projeto** (PWA e site); navegador dos dois checkouts aprovado, incluindo validação antes do POST, compra gratuita/legada sem CPF, troca de escopo, repetição exata da intenção incerta e 360 px. Os três testes PWA já integram os 56 acima. |
| `git diff --check` | Sem erros nos quatro repositórios. |
| Migração 002 | Somente `--plan`: pré-requisito 001, seis tabelas, uma coluna, quatro flags inicialmente desligadas e nenhuma agenda ativada. Checksum `16f5c80341162fd161b4f5c872451f7dd0f2a1e70ed7f4e73390445dcfee78b7`. |
| Revisão independente | Onboarding/filas e adaptador split revisados em frentes separadas; achados de concorrência, atualização cadastral, juros/multa e estado financeiro foram tratados e cobertos por regressão. Os limites operacionais deste relatório permanecem. |
| Publicação, schema real e homologação Asaas | **Não executados** nesta fase. |

Os testes de navegador usam componentes reais, autenticação fictícia e API local em memória, com carregamento de arquivos de ambiente desativado e requisições externas bloqueadas. São verificações da UI e de seus contratos simulados. Capturas do Studio foram inspecionadas em desktop e 360 px e ficaram na pasta temporária `/private/tmp/faith-asaas-review-20261226`; não são evidência de cliente real ou anexos permanentes. Logs dos gates finais ficaram em `/private/tmp/faith-events-phase2-20261226`.

Os builds mantêm avisos de chunks acima de 500 kB e, no Studio, importação estática e dinâmica de `qrcode`; os comandos terminaram com sucesso. Esses avisos não substituem uma avaliação futura de desempenho em dispositivos reais.

Gates locais aprovados não equivalem a aprovação comercial, homologação Asaas, aplicação de schema ou autorização de publicação. Cada etapa precisa de registro próprio. Esta entrega permanece local, com defaults desligados e sem movimentação financeira real.
