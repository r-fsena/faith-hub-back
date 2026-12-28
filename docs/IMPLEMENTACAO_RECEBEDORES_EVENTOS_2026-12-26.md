# Recebedores de Eventos — primeira etapa da implementação

**Data:** 26/12/2026. **Estado:** primeira etapa concluída e validada localmente. **Escopo:** cadastro interno e preparação financeira, sem publicação ou movimentação real.

## Comportamento desta entrega

O Studio oferece, dentro de Eventos e mediante a flag `events.receiver_registry`, cadastro do titular financeiro e de uma conta bancária de mesma titularidade. Um recebedor pertence à organização, ao ambiente e, quando selecionada, a uma unidade. Perfis financeiros autorizados podem salvar, corrigir e enviar o cadastro para revisão interna.

Os estados são **Cadastro salvo** e **Enviado para revisão**. Ambos mantêm `provider_status=NOT_PROVISIONED` e `payouts_enabled=false`. Não representam conta Asaas criada, documentação aprovada, split configurado ou dinheiro transferido.

O formulário desta primeira versão aceita CNPJ numérico ou alfanumérico e banco de mesmo CNPJ. A validação local segue o [manual de dígitos verificadores da Receita Federal](https://www.gov.br/receitafederal/pt-br/centrais-de-conteudo/publicacoes/documentos-tecnicos/cnpj/manual-dv-cnpj.pdf); isso não comprova credenciamento desse titular no provedor. Credenciamento de pessoa física e conta de terceiro dependem de regras específicas futuras. Os dados completos são solicitados novamente na substituição da conta; consultas retornam campos mascarados.

O simulador financeiro é local e usa valores hipotéticos, sem salvar ou modificar a política comercial. Mantém a comissão sobre a venda após descontos e os custos com a plataforma. Expõe separadamente comissão comercial, valor devido ao organizador, parcela líquida da plataforma, outros custos e eventual insuficiência de recursos.

## Decisão comercial preservada

O Faith Hubs assume a responsabilidade pela plataforma, contratações, definição de comissões e condução das reversões. A taxa efetiva continua configurável no ambiente; 5% é apenas exemplo. A parametrização de reservas, subsídios e devolução da comissão ainda precisa ser fechada antes de execução financeira.

## API e proteção dos dados

- `GET /event-recipients`: lista mascarada, limitada ao tenant, ambiente e unidades permitidas.
- `POST /event-recipients`: cria rascunho interno.
- `PUT /event-recipients/{id}`: substitui os dados completos usando revisão otimista; retorna para rascunho.
- `POST /event-recipients/{id}/submit`: registra envio à revisão interna, sem chamar o Asaas.

Papéis explícitos: `SUPERADMIN`, `PASTOR`, `ADMIN` e `TREASURER`. Cadastro abrangente da organização exige acesso a todas as unidades ou SUPERADMIN. Um operador restrito não lê nem modifica dados de outra unidade ou organização. Vínculo e revisão são conferidos pelo servidor.

Dados completos do CNPJ e banco são protegidos com AES-256-GCM. A autenticação dos dados cifrados inclui organização, ambiente, ID e revisão. Segredo dedicado, sem reutilização de credenciais de assinatura SaaS. Respostas e auditoria não carregam o banco ou documento completos; alterações e envio à revisão usam auditoria na mesma transação.

A declaração de autorização do formulário é uma atestação do operador registrada na auditoria. Não substitui o instrumento de representação e os consentimentos que o arranjo com o Asaas exigir.

## Configuração e implantação futura

A flag está desligada por padrão. Seu catálogo é separado de `EVENT_FEATURES` para preservar o checksum da migração histórica de comércio de Eventos. Nenhuma flag foi ativada nesta entrega.

A nova migração é `migrate_event_receiver_registry.cjs`. A execução sem argumentos imprime somente o plano, sem carregar credenciais ou conectar ao banco. Aplicação de schema, configuração de segredo/IAM e ativação precisam de avaliação de impacto, autorização e reversão específicas segundo o [fluxo formal](FLUXO_IMPLEMENTACAO_E_PUBLICACAO.md).

O segredo dedicado usa `EVENT_RECEIVER_DATA_SECRET_ARN`, propósito `EVENT_RECEIVER_DATA`, ambiente explícito, `key_id` e `key_base64` com chave AES de 32 bytes codificada em Base64. Região: `EVENT_RECEIVER_DATA_SECRET_REGION`, `AWS_REGION` ou `us-east-2`. O keyring opcional `previous_keys` relaciona IDs anteriores às respectivas chaves Base64. A escrita usa a chave atual e a leitura admite as anteriores retidas. Rotação precisa preservar essas chaves enquanto houver registros que dependam delas. Não inserir valores de segredo neste documento, no repositório, em logs ou nas respostas da API.

O caminho de segredo deve ser coberto por permissão restrita de leitura da função. A proposta de infraestrutura em `serverless.yml` inclui o ARN configurado ou o prefixo dedicado `faith-hub/events/receiver-data-*`; qualquer aplicação dessa alteração de IAM precisa ser revisada no manifesto futuro. Não houve criação de segredo, alteração de IAM na AWS ou acesso a segredo real nesta implementação.

A migração recusa o rótulo `--target=isolated`: não há isolamento implantado que o justifique. Sua aplicação futura exige `--apply --target=production` e referência em `EVENT_RECEIVER_SCHEMA_CHANGE_APPROVED`, além do processo formal. Essas opções não foram executadas. O plano foi gerado e conferido com a flag desligada e sem alterar a migração histórica.

Para uma publicação futura, a contenção inicial será manter/desligar a nova flag e reverter apenas os componentes aprovados. Preservar cadastros e auditoria; não apagar a tabela como reversão automática. O manifesto deverá identificar versões, schema, configuração e procedimento de reversão específicos.

## Limite funcional e próximas etapas

Esta entrega não modifica o adaptador Pix estático, o recebimento central atual nem o checkout de ingressos. Não implementa chamadas reais de abertura de subconta, cobrança com split ou transferências. O próximo estágio depende de homologar a jornada documentada de cobrança, suas reservas/expiração, custos definitivos, reversões e distribuição. A configuração de retirada automática nativa no BaaS ainda precisa ser confirmada com o Asaas.

Para chegar à execução financeira, faltam:

1. Enquadramento e habilitação do arranjo junto ao Asaas, com autorizações dos titulares.
2. Provisionamento/consulta de situação das subcontas e associação segura às carteiras.
3. Emissão de cobrança com split, preservando reservas e tratamento de pagamento tardio.
4. Conciliação de pagamento, split, disponibilidade e estornos por destinatário.
5. Retirada para destino bancário aprovado, com política de agenda/reserva, idempotência e tratamento de falhas.
6. Homologação com evidências e publicação explicitamente autorizada.

Referência de negócio: [split, subcontas e banco externo](ASAAS_SPLIT_SUBCONTAS_REGRAS_NEGOCIO_2026-12-26.md).

## Validação

| Verificação | Resultado |
| --- | --- |
| Backend `npx tsc --noEmit` | Aprovado após os ajustes finais do backend. |
| Backend `npm test` | 452 testes aprovados, nenhum erro; inclui 11 testes de recebedores e 6 de cálculo. |
| Studio `npm run build` | Tipagem e build aprovados após o ajuste visual final. |
| Studio `npm run test:events` | 8 regressões de criação/edição de eventos aprovadas. |
| Studio `npm run test:events:receivers` | 3 testes de simulação e apresentação aprovados. |
| Studio teste no navegador | Cadastro, máscaras, revisão, conflito 409, envio duplicado, troca de escopo, permissões e responsividade aprovados. |
| PWA `npm run build` | Tipagem, 53 testes e build aprovados. |
| Migração sem argumentos | `PLAN_ONLY`, nenhuma conexão com banco ou leitura de segredo. |
| Revisão independente | Isolamento, autenticação, criptografia, flags e auditoria revisados; ajuste de atestação no envio à revisão corrigido e retestado. |

O navegador usou componentes reais com dados fictícios e API local em memória, sem chamadas externas. Capturas finais inspecionadas: [desktop](assets/event-receivers-20261226/receiver-studio-desktop.png) e [celular de 360 px](assets/event-receivers-20261226/receiver-studio-mobile.png). Não representam uma homologação do Asaas nem da persistência em MySQL real.

Prévia reproduzível a partir de `faith-hub-web`: `npm run preview:events:receivers`, em `http://127.0.0.1:5234`. O script usa `envFile:false`, sessão fictícia e destinos locais; não iniciar `npm run dev` como substituto desse procedimento. A prévia somente está disponível enquanto o processo estiver em execução. Teste de navegador: `npm run test:events:receivers:browser`, com Chrome local ou `CHROME_PATH` explícito.

Resumo estruturado: [validação da etapa](VALIDACAO_RECEBEDORES_EVENTOS_2026-12-26.json). As alterações estão na branch local `feat/event-receiver-foundation-20261226` de backend e Studio, sem commit, merge ou publicação nesta etapa; trabalhos locais anteriores foram preservados.

Nenhum teste de integração com banco real ou API autenticada do Asaas foi executado. Aplicação de schema, configuração de segredo, credenciamento efetivo, cobrança com split, transferência e ativação de produção continuam fora da entrega desta primeira etapa.
