# Asaas em Eventos — identificação e recebimento centralizado

**Consulta:** 16/12/2026, documentação oficial e adaptador local. Nenhuma chamada autenticada, cobrança, transferência, configuração de receptor ou alteração financeira foi realizada nesta análise.

## Conclusão

A API oferece recursos para relacionar recebimentos aos registros do Faith Hubs. A visão completa **igreja → evento → pedido → comprador → pagamento → valor devido/repasse** deve ser consolidada pelo Faith Hubs; a documentação consultada não comprova um relatório nativo do Asaas com essa hierarquia para nosso modelo centralizado.

| Identidade/recurso | Papel na operação |
| --- | --- |
| Igreja organizadora | Cliente do Faith Hubs, identificado por `organization_id`; organiza o evento e possui valor a receber. |
| Comprador | Conta autenticada responsável pelo pedido; pode comprar para outras pessoas. |
| Participante/titular | Pessoa que usa um ingresso; não corresponde necessariamente ao comprador ou pagador. |
| Cliente no Asaas | Cadastro associado à cobrança; seu `customer` não representa automaticamente a igreja organizadora. |
| Pagador bancário | Pessoa que efetivamente paga o Pix; pode diferir do comprador autenticado. |
| Recebedor | No desenho aprovado, conta central dedicada de Eventos da plataforma. |

O Asaas permite cadastrar um cliente, guardar seu ID e vinculá-lo à cobrança por `customer`. Também oferece `externalReference` para relacionar o cadastro e a cobrança aos identificadores da aplicação. O cadastro da igreja usado em sua assinatura SaaS não a transforma em recebedora dos ingressos. Fontes: [cadastro de clientes](https://docs.asaas.com/docs/criando-um-cliente), [criar cobrança](https://docs.asaas.com/reference/criar-nova-cobranca).

## Particularidade do Pix atualmente implementado

O adaptador usa QR estático com valor definido, validade e uso único. Nesse fluxo, o Asaas não recebe previamente um `customer`: após o pagamento, importa os dados do pagador e cria a cobrança. O campo `pixQrCodeId` identifica o QR que originou o recebimento. Portanto, a identidade bancária não pode substituir silenciosamente a conta do comprador ou os participantes da caravana. Fontes: [QR estático](https://docs.asaas.com/docs/o-que-e-qr-code-estatico), [referência do endpoint](https://docs.asaas.com/reference/criar-qrcode-estatico).

A referência que o código envia é `faithhub:event:{organization_id}:{order_id}`. O Asaas documenta a preservação da referência nas transações recebidas pelo QR. O nosso banco resolve o evento e o nome da igreja pelo pedido; a descrição enviada hoje é genérica. Fontes: [persistência de externalReference](https://docs.asaas.com/changelog/campo-externalreference-na-cria%C3%A7%C3%A3o-de-qrcodes-est%C3%A1ticos), [consulta de cobranças](https://docs.asaas.com/reference/listar-cobrancas).

O adaptador atual normaliza ID da cobrança, ID do QR, referência, valor, status, data e estornos. Ele não mantém um vínculo normalizado `customer_id`/pagador no modelo de Eventos. Caso a visão detalhada do pagador no Studio seja requisito, será necessário acrescentar essa projeção com acesso restrito e minimização de dados. Isso é uma recomendação, não uma entrega já publicada.

## Recebimento e repasse

Há duas possibilidades documentadas:

1. **Receber centralmente e transferir depois.** A API permite transferências para conta bancária externa ou chave Pix, com referência própria. A criação da transferência e sua conclusão são estados diferentes; confirmação, falhas e cancelamentos devem ser conciliados. A capacidade do endpoint não comprova o enquadramento comercial da operação específica. Fonte: [transferências externas](https://docs.asaas.com/reference/transferir-para-conta-de-outra-instituicao-ou-chave-pix).
2. **Split automático.** Cada recebedor precisa de conta Asaas e `walletId`. Subcontas são uma opção de estrutura, não sinônimo de cadastro `customer`. A conta também precisa estar habilitada para Split. Fonte: [Split de pagamentos](https://docs.asaas.com/docs/split-de-pagamentos).

O Split percentual incide sobre o **líquido após tarifas**. A regra aprovada no Faith Hubs calcula o valor da igreja a partir da venda e cobra um percentual fixo, absorvendo as tarifas do gateway na plataforma. Logo, copiar o percentual diretamente para o Split alteraria o resultado financeiro. Uma eventual adoção de Split exige desenho e testes próprios; o adaptador atual não envia Split. Fonte: [regras de cálculo](https://docs.asaas.com/docs/split-faq).

O livro financeiro atual calcula comissão/líquido e ajustes por estorno. Repasse bancário automático ainda não foi implementado. O percentual comercial efetivo e o procedimento/prazo de repasse permanecem pendentes; 5% é apenas exemplo da simulação.

## Visibilidade recomendada

Consolidar no Studio, com autorização financeira por igreja/unidade: evento, pedido, comprador, pagamento/QR de origem, bruto, percentual/revisão congelados, comissão, líquido, estornos e situação do repasse. O coordenador da caravana e o comprador não recebem essa visão financeira de terceiros.

No Asaas, usar os IDs e a referência para conciliação. Para Splits efetivamente configurados há consulta por interface, filtros e exportação; isso não representa automaticamente os valores que o nosso livro registra como devidos. Fonte: [consulta de Splits na interface](https://docs.asaas.com/docs/consulta-de-splits-via-interface).

## Condições antes de ativar

Homologar no sandbox os dados efetivamente retornados, correlação, valor, pagamento por terceiro, confirmação duplicada, expiração, estorno parcial e recuperação de timeout sem QR conhecido. Concluir o procedimento auditável de exceções, configurar receptor/segredo, webhook, conciliação por tenant, agenda e alarmes. A capacidade documentada da API não substitui essa homologação nem a configuração da conta concreta.
