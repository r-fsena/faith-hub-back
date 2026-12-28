# Asaas no Faith Hubs: split, subcontas e regras de cálculo

**Referência para validação de negócio — 26/12/2026**

O split atende à divisão de recebimentos entre a plataforma e o organizador, mas sua configuração precisa traduzir corretamente a política comercial. **Cobrar da igreja um percentual da venda, com o Faith Hubs absorvendo as tarifas, produz um resultado diferente de configurar esse mesmo percentual no split nativo.** A titularidade da cobrança e a habilitação das contas também precisam de confirmação antes da implementação financeira.

Este documento aprofunda a [análise de recebimento centralizado de 16/12](ASAAS_EVENTOS_RASTREABILIDADE_E_REPASSE_2026-12-16.md). Reúne documentação oficial pública e inspeção do código local. Não houve consulta autenticada a contas, criação de subcontas, cobrança, transferência, alteração de configuração ou publicação. A documentação do provedor não comprova a habilitação da conta concreta do Faith Hubs.

**Complemento de 26/12:** a seção 12 compara o modelo de marketplace com a Pagar.me e acrescenta a leitura dos termos do Asaas. O caminho priorizado para validação passa a ser **igreja/produtor emissor em subconta → comissão ao Faith Hubs → disponibilidade e eventual transferência bancária**, mediante aprovação da operação. Conta adicional para Eventos não deve ser presumida.

As classificações usadas são:

- **Documentado:** comportamento descrito pelo Asaas, com fonte próxima ao texto.
- **Implementado localmente:** comportamento observado nos arquivos indicados; não certifica configuração de produção.
- **Proposta para validação:** regra ou desenho sugerido para o Faith Hubs.
- **Pendente:** decisão de negócio ou resposta do provedor ainda necessária.

## 1. Identidades e responsabilidades

| Conceito | Significado no fluxo |
| --- | --- |
| Tenant / igreja | Fronteira de dados do Faith Hubs, identificada por `organization_id`. |
| Campus / filial | Unidade operacional da igreja. Seu cadastro não comprova existência de filial jurídica ou conta financeira independente. |
| Organizador / produtor | Responsável pelo evento. Precisa ter vínculo financeiro aprovado com a operação. |
| Comprador | Conta responsável pelo pedido; pode comprar vários ingressos. |
| Participante | Pessoa vinculada ao ingresso; pode ser diferente do comprador. |
| Pagador bancário | Titular de quem parte o pagamento; pode ser uma terceira pessoa. |
| Cliente Asaas (`customer`) | Cadastro do pagador utilizado na cobrança. Não concede direito a receber o dinheiro. |
| Conta emissora | Conta em que a cobrança é criada e à qual pertencem os recursos operacionais dessa cobrança. |
| Carteira (`walletId`) | Identificador de uma conta Asaas para receber valores; não autentica a integração. |
| Chave de API | Segredo usado para operar uma conta, sujeito a permissões. Não é o `walletId`. |
| Beneficiário financeiro | Titular aprovado do direito a receber; pode coincidir com a matriz, uma filial ou um produtor autorizado. |

**Documentado:** clientes pertencem à conta em que são cadastrados; cobranças usam o respectivo `customer`. O cadastro deve ser reutilizado e sua criação concorrente controlada para evitar duplicação. Fontes: [clientes](https://docs.asaas.com/reference/clientes), [cadastro de clientes](https://docs.asaas.com/docs/criando-um-cliente).

**Proposta:** relacionar o cliente por ambiente, conta emissora e comprador. O ID de cliente usado na assinatura SaaS de uma igreja não deve ser reutilizado cegamente em outra conta emissora. Manter separados os domínios de assinatura do Faith Hubs e venda de ingressos.

O Asaas orienta manter a cobrança na conta responsável pela venda ou serviço. Portanto, escolher a emissora exige validar o papel contratual da plataforma e do organizador. Ter um painel central no Studio não exige, por si só, que todas as cobranças pertençam à conta do Faith Hubs. [Titularidade no split](https://docs.asaas.com/docs/split-de-pagamentos).

## 2. Subcontas, arranjo e igrejas com filiais

### 2.1 O que a subconta resolve

**Documentado:** cada subconta separa clientes, cobranças, saldo e configurações. No modelo não-BaaS, o titular utiliza a experiência do Asaas; BaaS integra serviços à plataforma. Criar subcontas pela API não substitui o enquadramento e a implantação comercial do BaaS. [Subcontas](https://docs.asaas.com/docs/subcontas).

A conta-pai deve ser pessoa jurídica. O cadastro de uma subconta admite titular CPF ou CNPJ, conforme os campos aplicáveis; isso não significa que o Faith Hubs deva aceitar qualquer pessoa física como produtora. Essa elegibilidade é uma decisão adicional. [Criar subconta](https://docs.asaas.com/reference/criar-subconta).

Raiz e subcontas formam um arranjo. Carteiras externas a ele só podem receber split se autorizadas na lista específica do Asaas. A retirada dessa autorização afeta splits pendentes. **Uma conta Asaas existente e seu `walletId` não bastam para prometer integração.** [Arranjo e carteiras externas](https://docs.asaas.com/docs/split-de-pagamentos).

**Pendente com o Asaas:** se contas existentes podem ser vinculadas à estrutura pretendida; como ingressar na lista de autorização externa; quais documentos, poderes e vínculos serão exigidos.

### 2.2 Proposta de correspondência financeira

| Situação no Faith Hubs | Tratamento proposto |
| --- | --- |
| Matriz e campus com o mesmo beneficiário | Compartilhar um beneficiário aprovado; manter o campus na classificação e nos relatórios. |
| Campus com titular financeiro independente | Cadastrar e aprovar vínculo próprio antes de receber. |
| Evento de produtor distinto da igreja | Exigir autorização e relação explícita entre evento, igreja e produtor. |
| Organizações em tenants diferentes | Manter isolamento; eventual relação financeira compartilhada exige autorização própria. |
| Troca de conta após início das vendas | Aplicar a novos pedidos após aprovação; preservar o destino e a trilha dos pedidos anteriores. |

Proposta de resolução: **beneficiário específico do evento → beneficiário aprovado do campus → beneficiário aprovado da organização**. Cada nível precisa estar dentro do escopo autorizado. Ausência de destino apto deve impedir o checkout pago. Nunca substituir por carteira de outro tenant ou por uma conta administrativa genérica.

A expressão “membresia” não define sozinha quem recebe. Eventos, mensalidades, contribuições e doações têm contextos distintos. Esta análise cobre ingressos; ampliar comissão para outros fluxos exige regra comercial própria.

### 2.3 Habilitação e manutenção das subcontas

**Documentado:** a avaliação começa na primeira subconta de produção, com limites temporários de dez subcontas, R$ 2.000 em cobranças emitidas por subconta e sessenta dias. Emissão conta mesmo sem pagamento; exclusão anterior ao pagamento recompõe o limite, estorno não. Atingir limites restringe operações e pode cancelar assinaturas/desativar links afetados. Cobranças anteriores continuam pagáveis; saldo disponível e retirada permanecem. A FAQ também prevê rejeição de novos recebimentos por split/Pix/transferência para subconta impedida. Homologação pode ser solicitada antes do bloqueio. [FAQ da avaliação](https://docs.asaas.com/docs/faq-periodo-de-avaliacao).

Esses são limites documentados do período, não um diagnóstico da nossa conta. O alcance por subconta, por raiz e por tipo de bloqueio precisa ser confirmado no enquadramento concreto.

No onboarding, aguardar pelo menos quinze segundos após a criação antes de consultar documentos. Se houver `onboardingUrl`, seguir esse canal; envio por API não o substitui. Associações podem exigir documentos adicionais, como ata de eleição. Aprovação geral é uma etapa verificável, não inferida do simples envio. [Fluxo de aprovação](https://docs.asaas.com/docs/detalhamento-do-fluxo-de-aprova%C3%A7%C3%A3o-de-subcontas).

Há confirmação anual dos dados comerciais, com aviso quarenta dias antes da expiração. O estado geral pode continuar aprovado enquanto os dados expirados restringem operações. [Confirmação anual](https://docs.asaas.com/docs/confirma%C3%A7%C3%A3o-anual-de-dados-comerciais-para-subcontas).

**Proposta:** controlar separadamente aprovação cadastral, validade dos dados, permissão de emissão, aptidão de recebimento, habilitação de split e situação da integração. Mostrar pendências no Studio e bloquear somente os fluxos financeiros afetados.

### 2.4 BaaS e credenciais

O BaaS depende de alinhamento com o Asaas. Para os perfis Puro/Misto, exige Whitelist de IPs habilitada, com o IP de saída autorizado, ou Autorização Externa ativa na principal; ao menos um mecanismo deve permanecer ativo. As diferenças desses perfis não ficaram definidas nas páginas públicas consultadas. [BaaS](https://docs.asaas.com/docs/sobre-baas).

A jornada BaaS tem orientação própria de identificação do Asaas como prestador; o playbook deve ser obtido com o provedor. Não prometer uma experiência que oculte integralmente o Asaas. [Criação com BaaS](https://docs.asaas.com/docs/cria%C3%A7%C3%A3o-de-subcontas-baas).

O gerenciamento de chaves pela principal envolve autorização temporária de duas horas e IP autorizado. A chave não pode ser recuperada depois; rotação exige substituição controlada. Após a avaliação, a documentação condiciona continuidade a BaaS ou filiais com o mesmo prefixo de CNPJ da principal. Igrejas clientes não se tornam filiais jurídicas do Faith Hubs. [Gestão de chaves](https://docs.asaas.com/docs/gerenciamento-de-chaves-de-api-de-subcontas).

Há diferença de redação entre “gerenciar” e “utilizar” as chaves nos guias: confirmar efeito exato e continuidade contratual. A [criação de subcontas](https://docs.asaas.com/docs/criacao-de-subcontas) também informa possíveis taxas de criação e configurações próprias por conta. A referência permite restringir permissões; enviar `accessTokenConfig` sem `permissions` concede todos os recursos atribuíveis. Definir explicitamente o mínimo necessário. [Permissões na criação](https://docs.asaas.com/reference/criar-subconta).

**Proposta:** segredos em cofre, sem exposição ao navegador, privilégios mínimos, rotação auditada e associação inequívoca entre ambiente, conta e finalidade.

## 3. Fluxo de cobrança com split

**Documentado:** no fluxo de cobrança avulsa, a distribuição vai no campo `split`. Apenas destinatários externos à conta emissora entram na lista; o saldo líquido remanescente fica com a emissora. [Cobranças avulsas](https://docs.asaas.com/docs/split-em-cobrancas-avulsas). O Checkout hospedado utiliza `splits`, no plural; são contratos diferentes. Nossa LP própria pode continuar própria usando o fluxo de cobranças. [Checkout com split](https://docs.asaas.com/docs/checkout-com-split-de-pagamento).

Contas novas ou que nunca utilizaram split têm criação bloqueada por padrão. A principal precisa habilitar o recurso em Integrações → Segurança, com confirmação própria; essa habilitação alcança as subcontas. Flag do Faith Hubs não substitui essa liberação. [Habilitação do split](https://docs.asaas.com/docs/split-de-pagamentos).

Fluxo proposto para o produto:

```mermaid
flowchart TD
    A[Pedido: igreja, unidade, evento e comprador] --> B[Resolver emissora e beneficiários aprovados]
    B --> C[Congelar preços, comissão e distribuição]
    C --> D[Validar viabilidade financeira]
    D --> E[Criar cobrança com split]
    E --> F[Conferir pagamento e emitir ingressos]
    E --> G[Conciliar cada split e eventuais retenções]
    G --> H[Confirmar disponibilidade na carteira]
    H --> I[Acompanhar transferência bancária, quando houver]
    F --> J[Estorno ou contestação, se ocorrer]
    J --> K[Conciliar reversão financeira e ingresso]
```

Na criação, guardar um retrato imutável do pedido: organização, campus, evento, comprador, emissora, titulares/carteiras, política e revisão, bruto, comissão, valores por item, IDs externos e referência. Alterar a configuração do ambiente não deve recalcular vendas anteriores.

O `externalReference` ajuda a correlação, mas não é uma garantia genérica de idempotência. Retentativas de criação após timeout exigem controle local e reconciliação antes de tentar novamente. A estratégia de notificações também deve ser definida para evitar mensagens duplicadas do Faith Hubs e do Asaas. [Guia de cobranças](https://docs.asaas.com/docs/guia-de-cobrancas).

## 4. Cálculos: regra comercial e distribuição financeira

### 4.1 Premissas do Faith Hubs

**Decidido pelo usuário:** percentual fixo configurável no ambiente; tarifas do gateway absorvidas pelo Faith Hubs. Em 26/12/2026, o usuário também definiu o Faith Hubs como responsável pela plataforma, pelas contratações, pela definição das comissões e pela condução das reversões. A responsabilidade da plataforma está definida; regras operacionais, reservas, limites e formalização contratual precisam refletir essa decisão.

**Implementado localmente, a validar como regra comercial definitiva:** base de comissão igual ao total efetivamente vendido após descontos; cálculo e distribuição em centavos; política congelada no pedido. Nenhuma alíquota efetiva foi aprovada nesta análise. **5% e todas as tarifas abaixo são hipóteses didáticas.**

Definições para uma cobrança, sem acréscimos ou ajustes posteriores:

| Símbolo | Significado |
| --- | --- |
| `G` | Valor pago pela venda após descontos, em centavos. |
| `b` | Comissão em pontos-base: 500 bps representam 5%. |
| `C` | Comissão comercial: `arredondar(G × b / 10.000)`. |
| `D` | Tarifas/deduções efetivamente incluídas no líquido desta cobrança. |
| `N` | Líquido disponível para a distribuição: `G − D`. |
| `R` | Direito econômico do produtor: `G − C`. |
| `S` | Parcela líquida que fica com o Faith Hubs nesta cobrança: `C − D`. |
| `E` | Custos adicionais fora desse líquido, como custos de conta/transferência, quando aplicáveis. |
| `M` | Resultado econômico da plataforma: `C − D − E`. |

Essa decomposição é nossa proposta contábil de conciliação. Distinguir custo já descontado do `netValue` de custo debitado depois evita cobrar duas vezes a mesma tarifa. `netValue` deve vir do provedor e ser reconciliado; não preencher com estimativa como se fosse definitivo.

### 4.2 Por que o percentual nativo muda o resultado

**Documentado:** `percentualValue` incide sobre o líquido, após tarifas aplicáveis. [Base de cálculo do split](https://docs.asaas.com/docs/split-faq). Os campos admitem duas casas para `fixedValue` e quatro para `percentualValue`. [Precisão dos campos](https://docs.asaas.com/docs/split-de-pagamentos).

Exemplo hipotético: venda de **R$ 100**, comissão comercial **5%**, dedução da cobrança **R$ 2** e nenhum custo externo adicional:

| Apuração | Valor |
| --- | ---: |
| Venda `G` | R$ 100,00 |
| Comissão comercial `C` | R$ 5,00 |
| Dedução do gateway `D` | R$ 2,00 |
| Líquido a distribuir `N` | R$ 98,00 |
| Produtor `R` | **R$ 95,00** |
| Faith Hubs `S` | **R$ 3,00** |

Enviar 95% do líquido ao produtor resultaria em R$ 93,10 para ele e R$ 4,90 para a plataforma. Enviar 5% do líquido ao Faith Hubs, com o produtor emitindo, produziria a mesma divisão. Ambos alteram o resultado pretendido.

### 4.3 Duas estruturas possíveis, sujeitas à aprovação

| Estrutura | Tradução do exemplo | Condição relevante |
| --- | --- | --- |
| Faith Hubs emite | Split fixo de R$ 95 ao produtor; sobra R$ 3 na emissora. | Alternativa condicionada ao papel efetivo da plataforma na venda e à aprovação contratual; não é a estrutura priorizada no complemento da seção 12. |
| Produtor emite | Split fixo de R$ 3 ao Faith Hubs; sobra R$ 95 no produtor. | Determinar corretamente o custo efetivo antes da configuração aplicável; contabilizar comissão comercial de R$ 5 e custo de R$ 2. |

A segunda estrutura é uma candidata a validar quando o organizador for o responsável pela venda. A primeira se aproxima do recebimento central originalmente discutido. **A facilidade do cálculo não decide a titularidade jurídica.** A regra documentada é conservar na emissora o líquido sem destinação. [Saldo da emissora](https://docs.asaas.com/docs/split-em-cobrancas-avulsas).

No modelo de produtor emissor, não basta configurar 5% nem usar uma tarifa estimada sem controle. Confirmar fontes de taxa, momento em que se tornam definitivas e limites para ajuste antes de assumir uma solução automática. Um percentual convertido a partir de uma taxa variável também fica sujeito a precisão e variação do líquido.

### 4.4 Limites e inviabilidade

Para preservar o produtor apenas com os recursos desta cobrança:

```text
R <= N
G − C <= G − D
C >= D
```

Exemplo: G = R$ 100; comissão de 1% = R$ 1; gateway = R$ 2. O produtor tem direito a R$ 99, mas a cobrança disponibiliza R$ 98. **Falta R$ 1.** Split não cria esse recurso nem oferece parcela negativa para resolver a diferença.

**Pendente:** bloquear a combinação inviável ou financiar um subsídio explícito por outro fluxo aprovado. O custo não deve ser transferido silenciosamente à igreja. Comissão zero com cobrança tarifada também requer financiamento. Eventos gratuitos continuam em fluxo sem cobrança.

A condição `C >= D` demonstra suficiência para preservar o produtor na distribuição. Para resultado final não negativo da plataforma, também é necessário cobrir os custos externos: `C >= D + E`.

É possível misturar fixos e percentuais, mas não há prioridade: todos usam o mesmo líquido. Num exemplo próprio, líquido de R$ 90, fixo de R$ 50 e percentual de 50% geram R$ 95 de obrigação, excedendo o disponível. O percentual não incide apenas sobre a sobra. Splits somente percentuais não podem somar mais de 100%. [Combinações e limites](https://docs.asaas.com/docs/split-faq).

### 4.5 Centavos, descontos e caravanas

O cálculo local arredonda a comissão total uma vez e distribui entre itens pelos maiores restos, com desempate pela ordem dos itens. Isso conserva os totais e permite reverter a comissão original de um ingresso.

Exemplo próprio, comissão de 5%:

| Item | Pago | Comissão alocada | Produtor |
| --- | ---: | ---: | ---: |
| 1 | R$ 33,33 | R$ 1,67 | R$ 31,66 |
| 2 | R$ 33,33 | R$ 1,66 | R$ 31,67 |
| 3 | R$ 33,34 | R$ 1,67 | R$ 31,67 |
| **Total** | **R$ 100,00** | **R$ 5,00** | **R$ 95,00** |

Uma caravana com cinco ingressos de R$ 100 e desconto de 10% vende R$ 450; a comissão hipotética de 5% é R$ 22,50 e o produtor tem direito a R$ 427,50. Coordenador e participantes não se tornam beneficiários financeiros por estarem na caravana.

**Proposta:** trabalhar internamente com inteiros em centavos e congelar a ordem/alocação dos itens. Homologar separadamente os resíduos do percentual nativo do Asaas: a quantidade de casas permitidas não define toda a política de arredondamento monetário do provedor.

## 5. Tarifas, parcelas e antecipação

As condições efetivas são específicas da conta; existe consulta de taxas. Preço público, simulação didática e contrato não são intercambiáveis. [Taxas da conta](https://docs.asaas.com/reference/recuperar-taxas-da-conta).

Em parcelamento, `fixedValue` é aplicado por parcela; `totalFixedValue` representa um total distribuído entre parcelas, com ajuste residual na última. Percentual usa o líquido de cada cobrança. Assim, um fixo de R$ 95 por parcela é muito diferente de R$ 95 no contrato inteiro. Validar também a suficiência do líquido de cada parcela. [Split em parcelamentos](https://docs.asaas.com/docs/split-em-parcelamentos).

Antecipação reduz o líquido por custos próprios e pode tornar inviável um split fixo antes válido. A documentação da antecipação automática de cartão menciona a maior taxa aplicável ao cartão no tratamento do fixo definido na emissão; confirmar o resultado efetivo por modalidade. [Split antecipado](https://docs.asaas.com/docs/split-em-cobrancas-antecipadas).

O endpoint de simulação de antecipação está indisponível no Sandbox. Portanto, testes locais e sandbox não encerram essa validação. [Simulador](https://docs.asaas.com/reference/simular-antecipa%C3%A7%C3%A3o).

**Proposta de escopo inicial:** validar Pix avulso antes de ampliar meios de pagamento; manter parcelamento, antecipação e custos de saque fora de qualquer promessa de margem fixa até fechar suas políticas. Isso é uma recomendação de evolução, não alteração já aplicada.

## 6. Pagamento, split, disponibilidade e depósito bancário

| Dimensão | Pergunta respondida |
| --- | --- |
| Pedido | A reserva está aberta, paga, cancelada ou em revisão? |
| Pagamento | O provedor confirmou/recebeu? Houve reversão? |
| Ingresso | Pode ser emitido, transferido, utilizado ou invalidado? |
| Split por destino | Foi configurado, executado, cancelado ou revertido? |
| Disponibilidade | O saldo pode ser movimentado ou está retido? |
| Transferência bancária | Foi solicitada, concluída, cancelada ou falhou? |

**Documentado:** confirmação e recebimento não são sinônimos em todas as modalidades. Pix e cartão percorrem eventos distintos. A emissão do ingresso deve obedecer à política da modalidade e à conferência do pagamento. [Eventos de cobrança](https://docs.asaas.com/docs/payment-events).

O Asaas não oferece escolha livre de uma data futura para executar o split. A FAQ relaciona execução ao recebimento; cada destinatário é conciliado individualmente. [Momento do split](https://docs.asaas.com/docs/split-faq).

O evento `PAYMENT_SPLIT_DONE` informa a liquidação de um split específico; correlacionar por `additionalInfo.splitId`. Com vários destinatários, uma única notificação não comprova a conclusão de todos. [Evento por split](https://docs.asaas.com/docs/split-em-cobrancas-avulsas).

No escrow, um split concluído pode continuar indisponível. A configuração da subconta emissora alcança os destinos; somente o destino ter escrow não produz a mesma retenção. O guia limita a custódia a 45 dias, prevê liberação assíncrona e consulta própria, sem webhook específico de encerramento documentado. Esse mecanismo exige confirmação de disponibilidade e enquadramento para a operação. [Split com escrow](https://docs.asaas.com/docs/split-for-accounts-with-escrow-account).

Saldo em carteira Asaas não equivale a crédito no banco externo. Transferências precisam de saldo disponível e têm estados e eventos próprios. [Transferências](https://docs.asaas.com/docs/transferencias). Entre contas Asaas, exige-se vínculo; não é uma transferência irrestrita a qualquer carteira. A documentação traz requisitos de segurança para contas novas desde 07/12/2026, considerando a data da principal para subcontas. [Transferência entre contas](https://docs.asaas.com/docs/transferencia-para-conta-asaas).

**Proposta de UX:** mostrar “pagamento recebido”, “distribuição concluída”, “saldo retido/disponível” e “transferência concluída” conforme evidência de cada etapa. Não chamar o valor calculado no ledger de repasse bancário efetuado. Não cancelar ingresso pago apenas porque o banco do organizador ainda não recebeu, salvo regra explícita de fraude/reversão.

## 7. Estornos e chargeback

### 7.1 O que o provedor permite

**Documentado:** o estorno de cobrança admite `value` e `splitRefunds`, com IDs dos splits e respectivos valores. Quando ambos são enviados, `value` define o total; as parcelas explícitas saem dos participantes e o restante da cobrança principal. Somente `splitRefunds` faz sua soma definir o total; omitir ambos solicita integral. Tarifas da cobrança, como compensação/notificação, não são devolvidas. Pix pode retornar erro por saldo insuficiente. [Estornar cobrança](https://docs.asaas.com/reference/estornar-cobranca).

O endpoint não identifica o ingresso que foi cancelado. Cabe ao Faith Hubs relacionar ingresso, valor pago, comissão original, destinatário, `splitId` e devoluções anteriores. Não presumir que o rateio automático coincida com nossa alocação por item. O estorno de parcelamento tem contrato próprio e não documenta o mesmo controle `splitRefunds`. [Estornar parcelamento](https://docs.asaas.com/reference/estornar-parcelamento).

Concluir somente após verificar os estados de estorno e a conclusão dos splits revertidos em `refundedSplits`. Solicitação aceita e presença de um objeto de estorno não comprovam devolução. [Conciliação de estornos](https://docs.asaas.com/docs/estornos).

### 7.2 Cancelamento de um ingresso numa compra conjunta

Hipótese: emissora Faith Hubs, itens de R$ 100 e R$ 50, comissão de 5%, dedução única irrecuperável de R$ 3, sem outros movimentos. Política proposta: devolver também a comissão do item cancelado.

| Situação | Produtor | Faith Hubs | Total nas carteiras |
| --- | ---: | ---: | ---: |
| Após venda de R$ 150 | R$ 142,50 | R$ 4,50 | R$ 147,00 |
| Débito para devolver item de R$ 50 | R$ 47,50 | R$ 2,50 | R$ 50,00 |
| **Após estorno** | **R$ 95,00** | **R$ 2,00** | **R$ 97,00** |

A tarifa original de R$ 3 continua como custo. Não recalcular uma tarifa hipotética de R$ 2 sobre a venda remanescente: isso criaria R$ 1 sem lastro. O exemplo depende de saldo suficiente, elegibilidade e limites de estorno; não é garantia de execução pelo provedor.

No exemplo de venda de R$ 100 com comissão de R$ 5 e tarifa de R$ 2, as carteiras contêm R$ 95 e R$ 3. Para devolver R$ 100 integralmente, o produtor devolveria R$ 95 e a principal R$ 5: **os R$ 2 de tarifa exigem saldo adicional** em relação aos recursos remanescentes dessa venda.

**Responsável definido:** Faith Hubs conduz as reversões e absorve as tarifas do gateway. **Regras ainda pendentes:** devolução da comissão, reserva financeira, tratamento da insuficiência após saque e de eventual custo adicional. O ledger local já reverte a comissão original do item; isso não configura automaticamente os débitos reais do Asaas.

### 7.3 Contestação de cartão

Na abertura de chargeback pode haver bloqueio na emissora, sem reversão imediata do split. Confirmação definitiva reverte repasses; vitória na disputa libera o bloqueio conforme processamento. Exigir reserva e conciliação próprias, sem confundir contestação com estorno voluntário. [FAQ de chargeback](https://docs.asaas.com/docs/faq-chargeback).

## 8. Alterações, falhas e conciliação

Atualização ordinária após confirmação é restrita: cartão confirmado, sem antecipação, até um dia útil antes da data prevista. A exceção de divergência permite ajustes em estados confirmados/recebidos, inclusive antecipados, alterando exclusivamente o campo `split`, sob suas condições. Não planejar “corrigir depois que pagar” como fluxo normal. [Atualizar cobrança](https://docs.asaas.com/reference/atualizar-cobranca-existente).

Omitir `split` na atualização preserva a configuração; enviar `null` ou lista vazia a desativa. Excluir e restaurar cobrança não restaura seus splits. [Atualização de splits](https://docs.asaas.com/docs/split-em-cobrancas-avulsas).

Quando o total excede o líquido no recebimento/antecipação, a divergência pode bloquear a distribuição e emitir `PAYMENT_SPLIT_DIVERGENCE_BLOCK`. O prazo documentado é de dois dias úteis; sem correção, os splits são cancelados e há `PAYMENT_SPLIT_DIVERGENCE_BLOCK_FINISHED`. Preservar pagamento, exceção financeira e prazo de tratamento como fatos separados. [Divergência](https://docs.asaas.com/docs/split-faq).

**Proposta de entrega de eventos:** autenticar a origem e persistir uma entrada durável antes de responder HTTP 200; processar com idempotência transacional. Conciliar por ambiente, conta, evento, pagamento e split. Repetição e concorrência não podem duplicar ingresso, comissão ou estorno. Não regredir por notificação antiga, preservando reversões financeiras legítimas, como estorno ou chargeback.

A documentação informa repetição de eventos, timeout de dez segundos, paralisação após quinze falhas consecutivas e retenção de até catorze dias. Ordem depende de envio sequencial ou paralelo; não existe ordem global presumida entre contas. [FAQ de webhooks](https://docs.asaas.com/docs/faq-de-webhooks).

**Pontos documentais a esclarecer:**

| Tema | Evidência e tratamento proposto |
| --- | --- |
| HTTP de sucesso | FAQ pede 200; página de penalização menciona outros 2xx. Padronizar 200. [Penalização](https://docs.asaas.com/docs/penaliza%C3%A7%C3%A3o-de-filas). |
| `REFUSED` | Introdução atual lista o estado, mas changelog de 2024 anuncia remoção. Tolerar estados legados/desconhecidos e confirmar contrato vigente. [Changelog](https://docs.asaas.com/changelog/removido-status-refused-em-splits). |
| Momento da execução | FAQ fala em recebimento; guia de escrow menciona confirmação. Validar por modalidade e acompanhar o evento real. |
| Cancelamento pela autorização externa | Pode não emitir o evento usual; conciliar pela consulta e pelo motivo retornado. [Eventos](https://docs.asaas.com/docs/payment-events). |
| Uso versus gestão de chaves | Confirmar restrição real após avaliação; não inferir continuidade irrestrita da integração. |

## 9. O que existe no projeto e o que precisa evoluir

Inspeção do código local em 26/12/2026:

| Área | Implementado localmente | Evolução necessária para split |
| --- | --- | --- |
| Recebedor | Global `PLATFORM_CENTRAL`, segredo dedicado a ingressos, verificação de ambiente/conta. | Cadastro de titulares, emissoras e carteiras aprovadas por contexto. |
| Pagamento | Pix via QR estático, valor definido, expiração e uso único. | Fluxo documentado de cobrança com divisão e contrato de recuperação/expiração. |
| Correlação | Pedido, referência externa, pagamento e `pixQrCodeId`. | Suportar a identidade do novo fluxo e os IDs de cada split. |
| Política | Percentual global por ambiente, revisão e fotografia por pedido/item. | Preservar a regra comercial e validar viabilidade financeira real. |
| Ledger | Comissão, direito do produtor e reversão por item. | Líquido/tarifas efetivos, distribuições, retenções e transferências. |
| Webhook | Autenticação, conferência com gateway e deduplicação do fluxo atual. | Entrada durável assíncrona, estados por split e reconciliação ampliada. |
| Repasse | DTO informa `MANUAL`. | Não há execução de split ou saque automático nesse adaptador. |

Evidências: [adaptador de pagamentos](../src/services/eventCommercePayments.ts), [serviço de comércio](../src/services/eventCommerceService.ts), [cálculo e ledger](../src/services/eventSettlementService.ts), [schema financeiro](../src/config/eventSettlementSchema.ts), [schema de comércio](../src/config/eventCommerce.ts), [política da plataforma](../src/functions/eventPlatform.ts).

O adaptador atual não envia split, exige `pixQrCodeId` e não normaliza `netValue`, custos reais ou estados de distribuição. O chamador de confirmação também não fornece custo efetivo ao ledger. **Não é uma capacidade que se ativa apenas por flag.**

No QR estático documentado, a cobrança surge após o pagamento, sem cliente previamente associado; o corpo de criação não contém split. A evolução precisa revisar emissão, identidade, reserva, expiração, cancelamento e recuperação. Isso não constitui afirmação de impossibilidade absoluta de qualquer combinação futura; a estratégia atual não implementa a divisão solicitada. [QR estático](https://docs.asaas.com/reference/criar-qrcode-estatico).

Qualquer implementação deverá seguir isolamento por organização/campus, autenticação e RBAC, auditoria financeira, limites de submissão pública e flags de tenant/ambiente. Carteiras e valores serão resolvidos no servidor. Nenhuma autorização de usuário, por si só, permite apontar recursos de outro tenant.

## 10. Matriz de validação antes de habilitar

Os cenários abaixo são critérios propostos, **não testes já executados contra o Asaas**.

| ID | Cenário | Resultado exigido |
| --- | --- | --- |
| V01 | Venda R$ 100 / comissão 5% / dedução R$ 2 | Produtor R$ 95; plataforma R$ 3; custo R$ 2 identificado. |
| V02 | Percentual nativo de 5% no líquido | Demonstrar diferença para comissão comercial; impedir tradução incorreta. |
| V03 | Comissão menor que dedução | Bloqueio ou subsídio explícito aprovado; produtor sem redução silenciosa. |
| V04 | Três itens com resíduos de centavos | Totais exatos e alocação determinística conforme exemplo. |
| V05 | Caravana com desconto | Comissão sobre total pago; direitos preservados por ingresso. |
| V06 | Matriz e campus com mesmo titular | Um beneficiário financeiro, classificação por campus correta. |
| V07 | Campus/produtor com titular independente | Vínculo aprovado e carteira correta antes de cobrar. |
| V08 | Tenant, conta ou carteira trocados | Rejeição sem movimentação ou exposição cruzada. |
| V09 | Falha/timeout na criação e webhook duplicado | Uma cobrança válida por pedido; um efeito por pagamento/split e um ingresso por item, sem duplicar devoluções. |
| V10 | Evento fora de ordem e consulta divergente | Sem regressão por evento antigo; reversões legítimas e exceções reconciliadas. |
| V11 | Split desabilitado, recebedor inapto ou sem autorização | Falha explícita; sem presumir distribuição. |
| V12 | Divergência acima do líquido | Alerta com prazo, correção ou cancelamento conciliado por split. |
| V13 | Vários destinos, somente parte executada | Estado individual e total pendente corretos. |
| V14 | Estorno parcial da compra de R$ 150 | Débito R$ 47,50 + R$ 2,50; remanescente R$ 95 + R$ 2. |
| V15 | Estorno integral, saldo insuficiente ou valor já sacado | Nenhum falso “devolvido”; complemento e recuperação conciliados. |
| V16 | Split concluído sob custódia | Exibir retenção até disponibilidade confirmada. |
| V17 | Transferência externa falha/cancelada | Preservar pagamento/split e mostrar falha bancária separadamente. |
| V18 | Período de avaliação, dados anuais ou chave expirados | Bloqueio do fluxo afetado e jornada de regularização. |
| V19 | Troca de percentual/beneficiário com pedidos abertos | Fotografias anteriores preservadas; novas condições só onde permitido. |
| V20 | Cartão parcelado, antecipação e chargeback | Validar separadamente antes de habilitar essas modalidades. |

O Sandbox documenta cobrança com split e fluxos de estorno/chargeback, com condições próprias para Pix e transferências. Onboarding simulado não comprova aprovação cadastral real; antecipação e cenários especiais exigem estratégia adicional. Confirmar cobertura de escrow, bloqueios e carteiras externas com o provedor. [Cobertura de testes](https://docs.asaas.com/docs/o-que-pode-ser-testado).

Aceite final proposto: conciliar pedido → cobrança → distribuição → disponibilidade → eventual transferência/reversão, com soma exata em centavos, rastreabilidade e ausência de acesso cruzado. Habilitação comercial e testes técnicos são evidências complementares.

## 11. Decisões para fechar a regra de negócio

| Decisão | Responsável pela validação | Situação |
| --- | --- | --- |
| Percentual comercial efetivo | Faith Hubs | Pendente; 5% é exemplo. |
| Base após descontos e devolução da comissão | Faith Hubs / contabilidade | Compatível com ledger atual; confirmar política definitiva. |
| Quem emite e responde pela venda | Faith Hubs / Asaas / contratos | Pendente. |
| Separação de Eventos e SaaS | Faith Hubs / Asaas | Preservar separação contábil e de integração; conta adicional do mesmo titular depende de aprovação. |
| BaaS, avaliação e continuidade das chaves | Asaas | Pendente de enquadramento da operação. |
| Subconta nova ou conta existente autorizada | Asaas / titular | Não presumir vínculo automático. |
| Titular por organização, campus e evento | Igreja / Faith Hubs / Asaas | Exige cadastro e poderes aprovados. |
| Tarifa real, fonte e momento de definitividade | Asaas | Necessário para tradução e conciliação financeira. |
| Margem insuficiente e reservas para devolução | Faith Hubs | Responsabilidade assumida; definir bloqueio/subsídio, reserva e fonte dos recursos. |
| Disponibilidade e saque externo | Faith Hubs / Asaas / titular | Definir prazos, custos, automatização e titularidade bancária. |
| Antecipação, parcelamento e chargeback | Faith Hubs / Asaas | Faith Hubs responsável pela gestão; definir escopo, condições e procedimentos com o provedor. |
| Evidência de homologação e ativação | Produto / engenharia / financeiro | Concluir antes de publicação/flags financeiras. |

### Perguntas objetivas ao Asaas

1. Qual enquadramento admite o Faith Hubs operando ingressos de igrejas independentes, com comissão percentual e custo do gateway absorvido pela plataforma? Qual conta deve emitir?
2. Para essa jornada, qual perfil BaaS e quais responsabilidades contratuais, de identificação de marca e comunicação são exigidos?
3. Como aproveitar contas Asaas existentes? Existe vinculação ao arranjo? Quem aprova e mantém a lista de carteiras externas autorizadas?
4. Quais documentos e representantes são exigidos de igrejas/associações e filiais? Como tratar produtores CPF, se forem admitidos pelo produto?
5. Depois da avaliação, qual a restrição exata sobre usar e gerenciar chaves? Como isso se aplica quando os clientes não são filiais do CNPJ da principal?
6. Quais custos entram no `netValue`, quando se tornam definitivos e quais são cobrados à parte? Como mudam com promoção, cartão, antecipação e estorno?
7. Quais regras exatas de centavos, atualização de split e bloqueio permitem preservar a comissão sobre a venda sem descontar a tarifa da igreja?
8. Em estorno parcial, quais limites/saldos são exigidos de cada split? O que ocorre após saque, custódia, antecipação ou saldo insuficiente? Qual comportamento quando só `value` é enviado?
9. Como e quando split, disponibilidade e transferência externa se completam por modalidade? Que automações de saque já existem na conta e como são controladas?
10. Qual suporte há no Sandbox para escrow, divergência, remoção de autorização, bloqueio cadastral, chargeback e filas? Como validar os casos sem simulação disponível?

**Recomendação:** fechar primeiro titularidade, enquadramento, beneficiários e equação econômica; homologar então Pix avulso e suas reversões. A evolução pode preservar a experiência da LP, do PWA e das caravanas, com o Studio oferecendo rastreabilidade financeira. Este documento prepara essa validação e não autoriza movimentação, migração ou ativação em produção.

## 12. Modelo de marketplace: plataforma e recebedores credenciados

### 12.1 Correspondência com a Pagar.me

A lembrança de seller/subsellers corresponde à estrutura de marketplace e vendedores credenciados. A documentação atual da Pagar.me utiliza sellers/recebedores, com recurso `recipient` na API v5. [Marketplace Pagar.me](https://docs.pagar.me/docs/overview-marketplace).

| Papel funcional | Pagar.me | Caminho correspondente no Asaas |
| --- | --- | --- |
| Plataforma que integra e administra a jornada | Marketplace | Conta principal e operação de subcontas/BaaS aprovada. |
| Igreja ou produtor credenciado | Recebedor (`recipient`) | Subconta em nome do titular financeiro, ou carteira externa autorizada quando admitida. |
| Identificação do destino do split | `recipient_id` | `walletId`. |
| Dados para receber no banco | Conta bancária do recebedor | Destino aprovado para retirada/transferência da conta Asaas. |
| Distribuição do pagamento | Regras de split | Regras de split entre carteiras Asaas. |
| Envio ao banco externo | Saque do saldo do recebedor | Transferência de saldo por Pix/TED; automação conforme habilitação. |

A criação de recebedor da Pagar.me inclui cadastro, `default_bank_account` e configurações de transferência. [Recebedor v5](https://docs.pagar.me/reference/criar-recebedor-1). Sua API de split explicita responsabilidade por tarifa (`charge_processing_fee`) e chargeback (`liable`), com disponibilidade restrita ao enquadramento PSP. Não foi identificado equivalente direto desses dois parâmetros no contrato de split Asaas consultado; pedir confirmação antes de transpor a lógica. [Split Pagar.me v5](https://docs.pagar.me/reference/split-1).

O Asaas documenta subcontas para marketplaces e operação individualizada por titular. [Criação de subcontas](https://docs.asaas.com/docs/criacao-de-subcontas). Pelo BaaS, a igreja pode utilizar a experiência do Faith Hubs sem acessar o dashboard do Asaas; ainda existe uma conta em seu nome, aprovação cadastral e enquadramento prévio com o provedor. [BaaS](https://docs.asaas.com/docs/sobre-baas).

**Conclusão funcional:** é possível projetar uma experiência semelhante à de plataforma com vendedores credenciados. Isso não torna idênticos os contratos, as responsabilidades ou os mecanismos de liquidação dos provedores.

### 12.2 O que os termos acrescentam ao desenho

Os termos públicos, atualizados em 26/11/2026, acrescentam:

- **4.2:** uma conta por titular; duplicidade depende de exceção comercial.
- **5.1.4–5.1.7:** responsabilidade solidária da principal, possível cobertura de saldo negativo das subcontas e consentimento/mandato para operar.
- **7.1, 7.3 e 7.5:** vínculo da cobrança à atividade do emissor, remuneração legítima no split e contrato com favorecidos; proibição de split que abranja o valor integral da cobrança gerada na subconta.

Fonte: [Termos e Condições de Uso](https://central.ajuda.asaas.com/hc/pt-br/articles/32096847160859-Termos-e-Condi%C3%A7%C3%B5es-de-Uso). Confirmar o contrato efetivamente aplicável; esta leitura orienta o desenho e não constitui parecer jurídico.

**Consequência proposta:** priorizar o organizador aprovado como emissor e o Faith Hubs como recebedor de sua remuneração. Contas separadas não devem ser tratadas como blindagem automática contra compensações financeiras. Preservar a segregação contábil e de integração entre ingressos e assinatura SaaS; uma segunda conta com o mesmo CNPJ requer aprovação específica.

### 12.3 Fluxo priorizado para validação

```mermaid
flowchart TD
    A[Faith Hubs: plataforma e conta principal] --> B[Credenciar igreja ou produtor e obter autorizações]
    B --> C[Subconta aprovada do titular financeiro]
    C --> D[Cobrança do ingresso emitida na subconta]
    D --> E[Pagamento e distribuição conforme regra aprovada]
    E --> F[Comissão líquida na carteira Faith Hubs]
    E --> G[Valor do organizador na própria subconta]
    G --> H[Saldo disponível, observadas retenções]
    H --> I[Manter saldo Asaas]
    H --> J[Transferir para conta bancária aprovada]
```

Esse desenho organiza a validação; não altera o adaptador atual. O cálculo continua sendo o da seção 4: no exemplo de venda de R$ 100, comissão comercial de R$ 5 e dedução de R$ 2, o organizador fica com R$ 95 e a plataforma recebe R$ 3. Quando a tarifa é debitada tecnicamente na emissora, sua absorção econômica pelo Faith Hubs precisa aparecer na composição e no contrato, sem desconto adicional à igreja.

É necessário confirmar como obter a tarifa definitiva a tempo de configurar a distribuição. Não se presume que um ajuste posterior ao pagamento seja permitido, nem que exista parâmetro nativo idêntico ao de responsabilidade por tarifa da Pagar.me.

### 12.4 Liquidação na carteira e no banco externo

O caminho documentado pelo Asaas é **distribuição entre carteiras → saldo disponível → transferência por Pix/TED**. `POST /v3/transfers` movimenta recursos da conta Asaas; exige saldo disponível e dados do destino. Não foi encontrado, nas fontes públicas consultadas, contrato de split que elimine a carteira intermediária e liquide diretamente no banco externo de cada favorecido. [Transferências externas](https://docs.asaas.com/docs/transferencia-para-contas-de-outra-instituicao-pix-ted).

| Modalidade proposta | O que pode ser afirmado | O que falta fechar |
| --- | --- | --- |
| Permanecer no Asaas | O beneficiário mantém saldo próprio. | Acessos, disponibilidade, custos e controles aplicáveis. |
| Retirada iniciada no Studio | A API documenta transferências do saldo. | Mandato, autorização de saída, limites, custos, destino e conciliação. |
| Transferência automática do Asaas | O produto existe na oferta geral. | Elegibilidade, configuração e autorização no arranjo de subcontas/BaaS contratado. |
| Rotina de transferências do Faith Hubs | É um desenho de aplicação sobre o endpoint documentado. | Aprovação, agenda, reserva, idempotência, autorizações e operação; não está implementado. |

A Central de Ajuda descreve transferência automática para a conta bancária principal, com token e horários próprios, restrições a quem só possui contas de terceiros e indisponibilidade para MEI. O artigo genérico não confirma configuração por API nem elegibilidade de subcontas BaaS. [Transferências automáticas](https://central.ajuda.asaas.com/hc/pt-br/articles/32040259922331-Como-funcionam-as-transfer%C3%AAncias-autom%C3%A1ticas-no-Asaas).

Para igrejas constituídas como associação, há orientações distintas por categoria: restrição a contas secundárias e possibilidade de conta de terceiro com documentação específica. Confirmar a finalidade e o enquadramento de cada cadastro; não concluir que qualquer banco/CPF de dirigente é destino permitido. [Conta secundária](https://central.ajuda.asaas.com/hc/pt-br/articles/57140722022427-O-que-%C3%A9-uma-conta-banc%C3%A1ria-secund%C3%A1ria-e-como-ela-funciona), [conta de terceiro](https://central.ajuda.asaas.com/hc/pt-br/articles/57140609981083-Quais-s%C3%A3o-os-requisitos-para-cadastrar-uma-conta-banc%C3%A1ria-de-terceiros).

### 12.5 Evidências necessárias para considerar o fluxo fechado

| Frente | Definição necessária | Evidência de fechamento |
| --- | --- | --- |
| Operação da plataforma | CNPJ da principal, enquadramento autorizado, produtos e tipos de recebedor. | Aceite escrito do Asaas e contrato/aditivo aplicável. |
| Titularidade da venda | Quem vende, emite, aparece ao pagador e atende cancelamentos. | Desenho aprovado por negócio, contratos e provedor. |
| Credenciamento | Dados/documentos, representantes, consentimentos, manutenção e estados de impedimento. | Jornada aprovada e subconta de homologação com trilha completa. |
| Matriz e campus | Titular por evento/unidade e quando há compartilhamento de conta. | Matriz de vínculos aprovada; campus não gera conta automaticamente. |
| Comissão e tarifas | Base, alíquota, precisão, custo definitivo, responsáveis e margem insuficiente. | Memória de cálculo conciliada com respostas reais, preservando a política comercial. |
| Banco de destino | Titularidade, conta principal/terceiro admitida, validação e troca segura. | Regras formais do Asaas para igrejas/associações e destinos aprovados. |
| Disponibilidade e saque | Retenções, prazos por modalidade, automático/manual, limites e custos. | Configuração permitida documentada e cenários de sucesso/falha conciliados. |
| Exposição financeira | Faith Hubs assume a responsabilidade da plataforma e reversões; detalhar saldo negativo, garantias e reserva. | Decisão de responsabilidade registrada; política operacional e contrato refletidos na integração. |
| Operação técnica | Autenticação, auditoria, webhooks, recuperação e conciliação por conta/tenant. | Matriz da seção 10 executada, com evidências; casos indisponíveis no Sandbox tratados com o provedor. |

Em termos de conclusão, são necessárias **três camadas de evidência**: regra comercial assinada pelos responsáveis do Faith Hubs; aprovação contratual/operacional do Asaas para esse arranjo; e homologação técnica com valores, destinatários e estados reconciliados. Uma resposta genérica de que “há split” não fecha essas três camadas.

### 12.6 Solicitação pronta para validação com o Asaas

Texto de trabalho; não enviado:

> Somos uma plataforma SaaS para igrejas e queremos credenciar igrejas/produtores como recebedores de ingressos. O desenho a validar é conta principal Faith Hubs, subconta em nome de cada titular aprovado, cobrança emitida pelo organizador e split da remuneração da plataforma. Matriz e campus podem compartilhar titular; outras unidades podem ter titular distinto.
>
> Nossa comissão será um percentual fixo configurável sobre a venda após descontos, com o custo do gateway absorvido economicamente pelo Faith Hubs. Precisamos confirmar o enquadramento, a composição financeira e o momento de definitividade das tarifas.
>
> O Faith Hubs assume a responsabilidade pela plataforma, pelas contratações, pela definição de comissões e pela condução das reversões. Precisamos refletir essa decisão nas condições e nos procedimentos da operação.
>
> Solicitamos validação escrita do modelo e indicação do contrato aplicável, incluindo: BaaS/subcontas e aproveitamento de contas existentes; elegibilidade de igrejas/associações e documentos; titularidade da cobrança; responsabilidades e garantias da principal; autorizações/mandatos; tarifas e divisão da remuneração; regras de estorno/chargeback; destino bancário admitido; e possibilidade de transferência automática em subcontas BaaS, com configuração, custos, limites, prazos e mecanismos de autorização.
>
> Também precisamos dos procedimentos de homologação e dos cenários que não podem ser simulados no Sandbox. Não pretendemos iniciar movimentações de produção antes de fechar o modelo e seus controles.

## 13. Conta bancária externa no credenciamento do recebedor

**Verificação adicional de 26/12/2026:** a API permite enviar recursos do saldo Asaas para um banco externo. Podemos desenhar o cadastro bancário do recebedor no Faith Hubs e utilizar esse destino nas transferências, sujeito às autorizações e condições aplicáveis. Isso é uma proposta de implementação; nenhum cadastro ou envio foi realizado.

### 13.1 O que a API comprova

| Operação | Evidência pública | Conclusão |
| --- | --- | --- |
| Criar subconta | `POST /v3/accounts`. | Não documenta `bankAccount` ou `default_bank_account` no corpo. |
| Transferir ao banco | `POST /v3/transfers`, com `bankAccount` ou chave Pix. | Permite informar o destino na solicitação de transferência. |
| Definir principal no Asaas | Central de Ajuda descreve cadastro/edição pela interface. | Não foi localizado endpoint público específico para configurar a principal da subconta por API. |
| Habilitar retirada automática nativa | Central de Ajuda descreve produto e condições gerais. | Disponibilidade e configuração no arranjo BaaS continuam a confirmar. |

Fontes do contrato de criação: [Criar subconta](https://docs.asaas.com/reference/criar-subconta). Fontes do banco principal: [Adicionar/editar conta principal](https://central.ajuda.asaas.com/hc/pt-br/articles/57140369002779-Como-adicionar-ou-editar-uma-conta-banc%C3%A1ria-principal-pelo-computador). Essa ausência no contrato público não prova impossibilidade de configuração por canal comercial específico; não devemos inventar um endpoint.

Na transferência, o objeto bancário documenta banco, nome e CPF/CNPJ do titular, agência, conta/dígito e tipo de conta. Os dados são enviados na própria requisição; o corpo não exige um ID de cadastro bancário prévio. Isso não dispensa validação ou eventual aprovação do destino. A permissão é `TRANSFER:WRITE`. [Transferir para outra instituição](https://docs.asaas.com/reference/transferir-para-conta-de-outra-instituicao-ou-chave-pix).

### 13.2 Jornada proposta para o Faith Hubs

1. Credenciar o titular financeiro e obter suas autorizações para a integração.
2. Cadastrar no Faith Hubs o destino bancário vinculado ao recebedor, organização e ambiente, com versão e trilha de aprovação.
3. Aprovar a subconta e conferir as condições do destino para aquele titular.
4. Cobrar os ingressos e conciliar a distribuição entre o organizador e a plataforma.
5. Quando houver saldo disponível, solicitar a transferência usando a credencial autorizada da subconta e o destino cadastrado.
6. Conciliar conclusão, falha ou cancelamento antes de exibir “recebido no banco”.

Uma rotina do Faith Hubs poderia automatizar as solicitações conforme política futura de agenda e reserva. Ela seria uma implementação sobre a API de transferências, distinta do produto nativo de retirada automática. Transferência requer saldo disponível e acompanha processamento próprio. [Fluxo de transferência externa](https://docs.asaas.com/docs/transferencia-para-contas-de-outra-instituicao-pix-ted).

**Resposta ao caso de uso:** podemos oferecer “dados bancários para recebimento” no credenciamento do recebedor do Faith Hubs. A confirmação documental disponível sustenta usar esses dados nas transferências; ainda não sustenta afirmar que o cadastro cria, sozinho, uma conta principal no Asaas e ativa retirada automática nativa.

### 13.3 Titularidade e retirada automática

Proposta inicial: priorizar conta bancária do mesmo titular da subconta e exigir procedimento próprio para exceções. A restrição de conta secundária para associações e o procedimento documental de conta de terceiro permanecem relevantes; não tratar a conta pessoal do dirigente como equivalente à da igreja. Fontes: [Secundárias](https://central.ajuda.asaas.com/hc/pt-br/articles/57140722022427-O-que-%C3%A9-uma-conta-banc%C3%A1ria-secund%C3%A1ria-e-como-ela-funciona), [Terceiros](https://central.ajuda.asaas.com/hc/pt-br/articles/57140609981083-Quais-s%C3%A3o-os-requisitos-para-cadastrar-uma-conta-banc%C3%A1ria-de-terceiros).

A retirada automática geral usa a conta bancária principal e exige token, além de condições de elegibilidade. O artigo não documenta como configurar essa função por API para subconta BaaS. [Retirada automática](https://central.ajuda.asaas.com/hc/pt-br/articles/32040259922331-Como-funcionam-as-transfer%C3%AAncias-autom%C3%A1ticas-no-Asaas).

**Pergunta técnica remanescente ao Asaas:** “No nosso arranjo BaaS, qual procedimento/API permite cadastrar e validar o banco principal da subconta e, se elegível, ativar retirada automática? Alternativamente, quais condições e autorizações devem ser cumpridas para a plataforma solicitar transferências com os dados bancários enviados em cada operação?”

Essa pergunta fecha o mecanismo de configuração e automação do destino. A decisão interna de que o Faith Hubs assume as responsabilidades da plataforma já está registrada e não fica pendente de nova escolha do usuário.
