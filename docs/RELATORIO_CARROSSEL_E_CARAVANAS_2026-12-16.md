# Eventos — carrossel de capa, caravanas e revisão de UX

**Atualização de infraestrutura em 16/12/2026:** MySQL de produção sincronizado e prova SQL isolada aprovada; ver [registro da operação](PUBLICACAO_SCHEMA_EVENTOS_2026-12-16.md). Asaas, publicação dos aplicativos e ativação das vendas continuam pendentes. As seções abaixo preservam o contexto da entrega local.

**Data:** 16/12/2026. **Estado:** incremento implementado localmente. Sem deploy, migração executada, alteração de flags reais ou chamadas financeiras reais. Complementa o [plano](PLANO_EVENTOS_LOTES_E_PAGINAS_PUBLICAS_2026-12-15.md) e sucede o [registro histórico da primeira entrega](RELATORIO_IMPLEMENTACAO_EVENTOS_2026-12-15.md).

## Carrossel de capa

- Até oito imagens por capa, com upload, miniaturas, ordenação, remoção e texto alternativo editável no Studio. Falhas parciais de envio preservam os arquivos já enviados.
- LP e prévia do Studio usam o mesmo componente visual. Botões, indicadores, setas do teclado, Home/End e gesto lateral permitem navegar. Não há rotação automática. Layout responsivo e foco visível; preferências de redução de movimento são respeitadas.
- SSR e imagem de compartilhamento usam a primeira imagem personalizada. Capa legada de uma imagem continua funcionando.
- URLs HTTPS, tipos raster, até 10 MB por arquivo e propriedade da mídia no tenant/evento são validados no servidor, inclusive para todas as imagens da sequência. URLs duplicadas e mais de oito itens são recusados.
- A nova flag `events.hero_carousel` nasce falsa. Depende de páginas públicas e do módulo contratado. Desligada, a página mostra apenas a primeira imagem; a sequência salva é preservada. O servidor impede alterar a sequência com a flag desligada, permitindo ajustes de texto que a conservem.
- Vídeo na capa fica adiado por decisão do usuário. O bloco independente de vídeo já existente não foi transformado em vídeo de capa.

## Caravanas com pagamento individual

Além da compra centralizada já implementada, a modalidade `INDIVIDUAL` permite ao responsável criar o grupo e compartilhar um convite. Cada integrante entra com identidade verificada, compra um ingresso para si e paga seu próprio pedido pelo preço normal do lote. O desconto da compra centralizada não se aplica a essa modalidade.

O convite tem validade, é revogável e tem somente seu hash persistido. Não reserva vagas nem concede acesso administrativo. Há limites de grupos, convites ativos e quantidade acumulada de participantes; joins concorrentes e transferências respeitam a exclusividade de um ingresso ativo por identidade no grupo. Criar o grupo usa chave idempotente. A criação de pedidos existentes é recuperada antes da avaliação de expiração ou revogação do convite, evitando segunda cobrança no retry.

LP e PWA compartilham o contrato de ofertas e pedidos. Novas adesões por convite exigem as flags de comércio, caravanas, adesão individual e página/checkout públicos, com LP publicada, inclusive quando o integrante está no PWA. A flag `events.caravan_individual_signup` continua falsa por padrão.

O painel do coordenador traz contagens de pendentes, confirmados, entradas, cancelados e revisão. Nomes ficam ocultos por padrão e aparecem apenas com consentimento explícito do próprio comprador. Não expõe pedidos, valores, contatos ou QRs dos integrantes. Transferir um ingresso limpa esse consentimento e troca a credencial. O coordenador é um vínculo limitado com o grupo, sem novo papel RBAC.

Histórico e revogação continuam disponíveis ao responsável com novas adesões desligadas. Despublicar a LP ou desligar rollout não apaga pedidos e ingressos existentes. O convite e a transferência são compartilhados manualmente; envio automático de e-mail/WhatsApp não foi implementado. Não há transporte, hospedagem ou assentos de ônibus nesta entrega.

## Revisão de UI e UX

A revisão cobriu a jornada de Eventos no Studio, LP e PWA, preservando tipografia, botões, tokens e organização existentes. Não constitui auditoria integral dos demais módulos.

| Ponto | Ajuste |
| --- | --- |
| Capa | Mesmos controles e apresentação no editor e na página pública; uso no celular sem rotação automática. |
| Edição | Aviso ao sair com alterações pendentes e bloqueio de ações concorrentes durante salvamento/envio. |
| Lotes | Releitura do evento após salvar para usar os IDs definitivos e evitar duplicação ao salvar novamente. |
| Upload | Contrato inclui nome do arquivo para a validação de extensão no servidor. |
| Linguagem | Distinção entre compra centralizada e pagamento individual; mínimo/desconto pertencem à compra centralizada. |
| Checkout | Remoção de CPF/telefone opcionais sem uso no adaptador atual, reduzindo coleta e preenchimento. |
| Coordenação | Contagens e consentimento explícito para nomes; ingressos permanecem na conta de cada titular. |
| Datas | Datas de calendário mantêm o mesmo dia no Studio, LP e PWA; não inventar horário com conversão de fuso. |
| Contraste | Texto e botões se adaptam às cores personalizadas para manter leitura na página e na prévia. |
| Continuidade | Histórico pelo Perfil, descarte de convite respeitado entre abas e recuperação de falhas com ação de tentar novamente. |
| Produção | Retirado rótulo técnico “Mock” do fluxo de edição. Controles sintéticos ficam apenas na prévia local. |

## Simulação local

A [central em localhost](http://127.0.0.1:5203) conecta Studio e LP usando dados sintéticos em memória. Inclui três capas artificiais, compras centralizadas e individuais, identidades fictícias independentes, confirmação explícita de Pix simulado e configuração Master demonstrativa. Não lê `.env`, não acessa banco/Cognito/Asaas e não envia mensagens. Instruções e limites: [prévia local](PREVIA_LOCAL_EVENTOS_2026-12-16.md).

## Schema e homologação

A migração preparada agora contempla doze tabelas, incluindo convites, e reparo aditivo das novas colunas/índice quando as tabelas iniciais já existirem. Seu checksum foi atualizado; nenhuma execução foi registrada em banco. Oito novas flags continuam falsas. O roteamento local/IaC inclui a coleção `/event-caravans`; nenhum recurso AWS foi alterado.

Foi preparado o [teste MySQL descartável](../tests/events-isolated/README.md), restrito a `127.0.0.1:53316`, credenciais sintéticas, marcador obrigatório e banco aleatório removido ao final. Exercita serviços reais com estoque concorrente, isolamento de tenant, consentimento, revogação/idempotência, confirmação e estorno, incluindo collation legada distinta. **O teste SQL não foi executado:** não há daemon Docker/MySQL disponível nesta máquina. O modo sem argumentos foi verificado e não abre conexão alguma. O cenário não substitui revisão do schema/triggers efetivos.

Continuam necessários antes da liberação de vendas reais:

1. MySQL isolado com migração e concorrência efetivas.
2. Asaas sandbox com conta central dedicada, confirmação, correlação, expiração e estorno parcial reais.
3. Percentual comercial efetivo, receptor, segredo, webhook, worker, alarmes e procedimento de repasse.
4. Implantação do runtime SSR e roteamento `/e/*`.
5. Manifestos com SHAs completos de checkouts limpos, gates, autorização e reversão por componente, conforme o [fluxo formal](FLUXO_IMPLEMENTACAO_E_PUBLICACAO.md).

A política financeira aprovada foi preservada: tarifas do gateway absorvidas pelo Faith Hubs, percentual fixo por ambiente cobrado da igreja e congelado por pedido/item, sem recalcular o histórico. Não foi definido nem aplicado um percentual comercial real; o 5% da simulação é somente ilustrativo.

## Validação final

- Backend: tipagem e **424/424 testes** aprovados.
- Studio: build, navegador de regressão e carrossel/editor aprovados, incluindo contraste e recuperação de erro.
- PWA: build e **53/53 testes** aprovados.
- Site: tipagem, build, **2/2 testes de apresentação**, **4/4 testes SSR** e navegador para carrossel, compra centralizada e modalidade individual aprovados.
- Simulação compartilhada: compra/Pix/QR/carteira/reutilização de caravana, snapshot financeiro e upload/rascunho/publicação aprovados, sem requisições externas. Seis cenários HTTP conferem imagens, criação idempotente, compra própria, privacidade/consentimento, revogação/recuperação e desligamento por evento.
- `git diff --check` passou nos quatro repositórios. Migração e IaC foram analisadas somente offline.

Capturas revisadas visualmente com dados sintéticos: [LP desktop](assets/eventos-20261216/lp-desktop.png), [carrossel no celular](assets/eventos-20261216/carrossel-mobile.png), [editor do Studio](assets/eventos-20261216/studio-capa.png) e [painel da caravana individual](assets/eventos-20261216/caravana-individual-mobile.png).

A checagem integrada também corrigiu duas diferenças da fixture: seleção inequívoca do formulário de compra no teste e retorno de status `ACTIVE` para novas caravanas fictícias, conforme o backend real. Os testes de produto permaneceram aprovados.

## Evidência

Os resultados da revisão, builds, testes e fontes deste incremento estão em [VALIDACAO_EVENTOS_2026-12-16.json](VALIDACAO_EVENTOS_2026-12-16.json). Testes sintéticos não comprovam disponibilidade em produção ou homologação financeira.
