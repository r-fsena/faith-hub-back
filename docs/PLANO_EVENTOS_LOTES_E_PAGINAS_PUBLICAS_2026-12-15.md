# Eventos: validade de lotes, compra externa e páginas públicas

**Atualização de infraestrutura em 16/12/2026:** MySQL de produção sincronizado e prova SQL isolada aprovada; ver [registro da operação](PUBLICACAO_SCHEMA_EVENTOS_2026-12-16.md). Asaas, publicação dos aplicativos e ativação das vendas continuam pendentes. As seções abaixo preservam o contexto da entrega local.

**Data inicial:** 15/12/2026. **Atualização:** 16/12/2026. **Estado:** implementação local ampliada com carrossel de capa e caravanas de pagamento individual; homologação e publicação pendentes.

Avaliação baseada no código local do Studio, backend, PWA e site, na base de conhecimento Faith Hubs e nas referências técnicas ao final. Não houve inspeção de schema, configuração de gateway ou disponibilidade por tenant em produção nesta análise. O diagnóstico inicial abaixo foi usado na implementação local. A primeira entrega está no [relatório inicial](RELATORIO_IMPLEMENTACAO_EVENTOS_2026-12-15.md). O incremento atual está no [relatório de carrossel e caravanas](RELATORIO_CARROSSEL_E_CARAVANAS_2026-12-16.md); não houve publicação nem alteração em banco real.

## 1. Decisão recomendada

Tratar os pedidos como uma evolução integrada de **Eventos e inscrições**, com quatro frentes:

1. Gestão de lotes com validade, categorias, sequência e avanço automático opcional.
2. Um serviço de oferta, reserva e compra compartilhado entre o PWA e a página externa.
3. Página pública por evento, com modelo inicial pronto, personalização por blocos e link estável para divulgação.
4. Compra por caravanas, com responsável, múltiplos participantes, ingressos individuais e acompanhamento do grupo.

A página pública pertence à igreja e ao evento. O visitante deve conseguir ler as informações sem conta, identificar-se e comprar no próprio fluxo, sem ser obrigado a abrir ou instalar o PWA. Quem já utiliza o PWA continua comprando em Eventos, com as mesmas regras de preço, disponibilidade e pagamento.

**Ampliação de escopo em 15/12:** compra centralizada por caravana passa a integrar o lançamento planejado. A premissa anterior de limitar o MVP a uma pessoa por compra foi substituída. A adesão à caravana com pagamentos individuais foi implementada localmente em 16/12, com ativação separada e homologação pendente. Ver o [benchmark de oito plataformas](BENCHMARK_CARAVANAS_TICKETEIRAS_BRASIL_2026-12-15.md).

**Pré-requisito crítico:** fechar identidade, recuperação de ingressos e pagamento real antes de liberar vendas pagas na LP. O checkout atual oferece parte da inscrição; não comprova uma jornada completa de recebimento e confirmação financeira.

## 2. Diagnóstico de entrada e trabalho planejado

| Frente | Identificado no código | Trabalho necessário |
| --- | --- | --- |
| Cadastro de evento | Título, descrição, imagem, vídeo, datas, local, publicação e lotes. | Organizar a gestão em uma página do evento, incluindo a nova página pública. |
| Validade do lote | O schema versionado prevê `sales_start_date` e `sales_end_date`; o checkout já filtra essas datas. | Confirmar schema real, expor e salvar datas no Studio e adotar política explícita de fuso e limites. |
| Ordem dos lotes | O checkout procura o menor preço; não há sequência comercial explícita. | Definir ordem por categoria e resolver corretamente esgotamento/encerramento. |
| Remoção de lote | O Studio retira o item do formulário; o backend atualiza/cria os enviados, sem arquivar os omitidos. | Pausa e arquivamento explícitos, sem apagar ingressos/histórico. |
| Capacidade | Há transação, lock e proteção para não reduzir capacidade abaixo do consumido. | Separar reservas temporárias de vendas confirmadas e tratar expiração, devolução e concorrência. |
| Checkout externo | Aceita dados de um participante e pode registrar `GUEST`. | Identidade verificada, titularidade do pedido e recuperação segura após cadastro/login. |
| Compra por caravana | O checkout atual baixa uma vaga/insere um ingresso; o PWA envia um participante. Não há entidade de caravana. | Pedido com N itens/participantes, reserva N, pagamento central e N ingressos; vínculo e painel de grupo. |
| Ingresso pago | Cria `PENDING` e reduz a disponibilidade. Cartão é rejeitado. | Criar cobrança real, correlacionar pagamento, confirmar, expirar e tratar exceções. |
| Carteira | A consulta autenticada filtra o usuário proprietário. Visitante usa retorno local no navegador. | Recuperação persistente da compra externa; não depender do armazenamento local. |
| Página do site | `/eventos-ingressos` é uma página comercial do Faith Hubs, com CTA de demonstração. | Rota e layout próprios para cada evento, com identidade da igreja e compra de ingresso. |
| Personalização | O editor do PWA já oferece padrões de blocos, rascunho, publicação, revisão e restauração. | Reutilizar padrões, criando documento próprio de LP por evento; não alterar o tema do PWA ao editar a LP. |
| Upload de capa | Há endpoint autenticado e segregado por organização. | Corrigir o consumidor de Eventos: espera `url`, mas o endpoint devolve `fileUrl/publicUrl`; enviar organização explicitamente. |

Esses são achados de implementação local. Confirmar colunas e recursos implantados faz parte da preparação futura, sem executar migrações antigas às cegas.

## 3. Jornada do organizador no Studio

Manter a entrada em **Conteúdo & Comunicação → Eventos & jornadas**. Ao abrir um evento, propor abas internas, sem multiplicar os menus gerais:

| Aba | Ações |
| --- | --- |
| Informações | Nome, descrição, datas, fuso, unidade, local, capa e vídeo. |
| Ingressos e lotes | Tipos/categorias de ingresso, lotes, preços, vagas, validade, sequência, pausa e avanço automático. |
| Página pública | Usar modelo, personalizar, visualizar desktop/celular, salvar rascunho, publicar, atualizar, despublicar e copiar link. |
| Inscrições | Visões Pessoas, Pedidos e Caravanas: responsáveis, participantes, reservas, pagamentos, exceções, ingressos e entradas, conforme perfil autorizado. |
| Portaria | Leitura de QR/código e conferência do estado do ingresso; preservar a operação existente. |

### Fluxo completo

Criar evento → configurar ingressos/lotes → preparar página a partir do modelo → revisar → publicar → copiar link → acompanhar inscrições → validar entradas.

Mostrar separadamente **visibilidade do evento**, **publicação da LP** e **abertura das inscrições**. Publicar uma página informativa não deve dar a entender que o pagamento já está operacional.

## 4. Validade e troca automática de lotes

### 4.1. Campos e regras

Campos propostos por lote: nome, categoria, posição na sequência, preço, quantidade, início de vendas, encerramento de vendas e estado operacional. Estados visíveis: agendado, disponível, reservas em andamento, esgotado, encerrado, pausado ou arquivado; parte desses estados pode ser calculada, sem duplicar fontes de verdade.

- Usar fuso identificado, inicialmente o da unidade/organização, visível no formulário. Persistir instantes em UTC.
- Separar a validade do lote das datas de realização do evento.
- As colunas legadas são `DATETIME` sem identificação de fuso. Inventariar a origem e a interpretação dos valores antes de convertê-los: não assumir UTC, não deslocar janelas existentes nem interpretar automaticamente um `00:00` antigo como validade pelo dia inteiro. Preservar a semântica anterior até uma conversão revisada, incluindo a passagem do fim inclusivo atual para o fim exclusivo proposto.
- Adotar início inclusivo e fim exclusivo. Se a igreja informar somente o último dia, interpretar como encerramento à meia-noite do dia seguinte no fuso escolhido e mostrar uma descrição clara.
- Exemplo: “Último dia: 20/12” permite compras ao longo desse dia; às 00:00 de 21/12 o lote deixa de aceitar novas reservas. Datas e exemplo são ilustrativos.
- Validar janela no backend em toda nova reserva/compra. O relógio ou contador do navegador serve à apresentação.
- Não permitir compras em lote pausado, arquivado, vencido, futuro ou sem vagas, mesmo por requisição direta com seu ID.
- Quando existir limite global do evento ou da categoria, respeitá-lo junto da quantidade do lote. Redução de capacidade não pode ficar abaixo de vendas e reservas válidas.

### 4.2. Categorias e sequência

**Categoria/tipo** representa o ingresso, por exemplo Geral ou VIP. **Lote** representa uma condição de venda daquela categoria, por exemplo 1º e 2º lote Geral.

VIP e Geral podem ficar à venda simultaneamente. O avanço ocorre dentro da categoria, pela ordem configurada, sem usar o preço como sequência. Eventos legados não devem ser classificados automaticamente com base no nome dos lotes: manter o comportamento manual até revisão do organizador.

### 4.3. Regra de avanço proposta

Disponibilizar “Avançar automaticamente os lotes” por evento, quando a flag do tenant permitir. Configurar avanço por validade, por esgotamento confirmado ou por ambos. Recomendação inicial: ambos, distinguindo reservas provisórias de vendas confirmadas.

1. O lote encerra por data ou quota de vendas confirmadas; o sistema procura o próximo da mesma categoria.
2. O próximo só abre se estiver habilitado, dentro da própria janela e com capacidade. Um intervalo entre datas deve aparecer como “Próximo lote abre em…”, sem antecipar a venda.
3. Se todas as vagas estiverem apenas reservadas, mostrar essa condição. Recomenda-se não encerrar definitivamente o lote só por bloqueios temporários que podem expirar.
4. Estorno ou liberação de reserva não deve reabrir automaticamente um lote anterior já encerrado. Reabertura e redistribuição de vagas exigem ação explícita e auditada.
5. Vagas não vendidas de um lote vencido não são transferidas silenciosamente para outro. A política de reaproveitamento pode ser acrescentada depois ou operada explicitamente no lote atual.
6. Com automação desligada, o organizador controla os lotes liberados manualmente; validade, capacidade e estado continuam obrigatórios. Desligar uma flag não pode tornar vendável um lote vencido.

Consulta de disponibilidade e checkout precisam aplicar a mesma regra. Um worker pode registrar transições e expirar reservas, mas atraso no agendamento não pode permitir venda vencida. Confirmar transições e auditoria de forma atômica, com revalidação no checkout.

### 4.4. Página aberta durante a virada

Se lote ou preço mudou antes de reservar, atualizar a oferta e pedir reconfirmação do usuário. Não cobrar automaticamente um valor maior. Após uma reserva válida, preservar preço e condições até seu vencimento, mesmo que o lote deixe de receber novas reservas nesse intervalo.

## 5. Compra pelo PWA e pela LP

### Usuário do PWA

Entrar → Eventos → escolher evento/categoria → conferir lote e preço atuais → identificar participante → reservar → pagar ou confirmar inscrição gratuita → consultar ingresso na carteira.

Preservar esse caminho. Não obrigar o usuário já identificado a preencher novamente dados disponíveis ou sair para a página comercial da plataforma.

### Usuário externo

Abrir link → conhecer evento → escolher ingresso → “Já tenho conta / Criar conta” dentro da jornada da LP → verificar identidade → conferir resumo → reservar e pagar → acompanhar a confirmação → acessar ingresso e suas compras pela própria página segura.

Recomendação para a primeira entrega: exigir conta/contato verificado antes da confirmação da compra. Isso atende o cadastro solicitado e permite recuperação em outro aparelho. Checkout totalmente sem conta pode ser evolução posterior, com prova de posse adequada.

### Conta, comprador, participante e membro

- Uma conta de acesso não equivale a cadastro pastoral, vínculo com a igreja ou permissão de Studio.
- Não reutilizar indiscriminadamente o `AuthContext` do PWA na LP: ele hoje pode chamar o cadastro automático de membro depois do login.
- Separar identidade do comprador, vínculo por organização, pedido, caravana e participante. Na compra individual, comprador e participante podem coincidir; na caravana, um responsável pode pagar para várias pessoas sem participar.
- A LP deve ter contexto próprio de autenticação do comprador, aproveitando identidade/Cognito onde for compatível, sem disparar contratação SaaS ou provisionamento de igreja.
- Para quem já é usuário do PWA, vincular compras à mesma identidade verificada. Comprador externo deve conseguir recuperar o ingresso na área segura da LP sem precisar tornar-se membro para isso.
- Pedido, ingresso e comprovante só podem ser consultados pelo titular autorizado. E-mail, telefone, CPF, ID previsível ou QR de divulgação não são credenciais de acesso.
- Ingressos legados `GUEST` precisam de estratégia de recuperação assistida/segura. Não associá-los automaticamente por simples igualdade de e-mail ou CPF informado.

### Compra por caravanas — escopo incorporado

O [benchmark de mercado](BENCHMARK_CARAVANAS_TICKETEIRAS_BRASIL_2026-12-15.md) distingue compra coletiva e delegação com compras individuais. A recomendação de produto para o Faith Hubs é manter a caravana como entidade do evento, capaz de reunir mais de um pedido, sem confundi-la com categoria, lote ou pagamento.

#### Modalidade A: compra centralizada, na primeira entrega

1. O organizador habilita caravanas no evento e define mínimo/máximo, categorias/lotes elegíveis, limites cumulativos e eventual condição comercial.
2. Pelo PWA ou pela LP, o responsável verifica sua conta e escolhe “Comprar para uma caravana”. Cria/seleciona o grupo, informa nome e, opcionalmente, origem/cidade e contato operacional.
3. Informa categoria, quantidade e dados de cada participante. A opção “Também vou participar” é explícita. Os demais integrantes não precisam criar conta para o responsável comprar; não inventar e-mails nem replicar CPF/e-mail do pagador em todos os ingressos.
4. Revê quantidade, valor unitário, desconto quando habilitado, taxas aplicáveis, total e condições. O backend reserva N vagas de forma integral e cria um pedido/cobrança central.
5. Confirmado o pagamento ou a inscrição gratuita, disponibilizar N ingressos individuais. Cada pessoa possui identificador, QR/código e estado de entrada próprios.
6. A área “Minha caravana” reúne os pedidos do responsável, participantes, pendências, ingressos e contagem de entradas. Pessoas podem chegar separadamente.

O responsável da caravana é uma relação com o grupo/pedido, não um novo papel administrativo ou concessão de `LEADER`. No primeiro fluxo centralizado, comprador verificado e responsável da compra são a mesma identidade; delegação de gestão a terceiros requer escopo próprio.

#### Modalidade B: adesão com pagamento individual, implementada localmente em 16/12

O responsável cria a caravana e compartilha um convite de adesão. Cada integrante se identifica, faz seu pedido e paga individualmente; o painel agrega os vínculos e estados autorizados. Um pagamento pendente não invalida os pagamentos dos demais.

É um grupo com vários pedidos, não uma cobrança central parcialmente paga. O convite não reserva estoque, não garante desconto e não concede acesso à lista privada, ao painel ou aos ingressos de outras pessoas. O coordenador acompanha os totais e os dados mínimos autorizados, sem receber automaticamente informações financeiras ou QRs de quem comprou por conta própria.

A implementação inicial usa o preço normal vigente do lote, sem aplicar o desconto da compra centralizada. Convites têm validade e podem ser revogados; a revogação não cancela compras anteriores. Os nomes ficam ocultos por padrão no painel do coordenador e só aparecem com consentimento do próprio comprador.

Preço especial com mínimo agregado exige política própria; não aplicar aumento retroativo nem refazer cobranças de participantes que já pagaram. Começar essa modalidade sem benefício agregado condicionado, ou com oferta explícita aprovada pelo organizador.

#### Reserva, lote e preço do grupo

- Criar caravana e preencher rascunho não reservam vagas nem congelam preço. Iniciar a reserva no passo de confirmação, evitando expiração durante uma longa digitação de nomes.
- Primeiro checkout coletivo com uma categoria/lote por pedido. Uma mesma caravana pode reunir pedidos posteriores em outros lotes, cada qual com suas condições congeladas.
- N vagas são reservadas atomicamente ou nenhuma é consumida. Se existem sete vagas e o pedido pede dez, mostrar saldo/alternativas e pedir reconfirmação; não completar em lote mais caro nem abrir lote futuro para acomodar o grupo.
- Respeitar capacidade global, categoria, lote, limites por pedido e limites cumulativos legítimos por comprador/evento. Não permitir contornar limites criando outra caravana ou repetindo pedidos.
- Desconto é opcional; comprar em grupo não o concede automaticamente. Definir mínimo/máximo por pedido, valor unitário ou percentual, elegibilidade, arredondamento e acumulação. Padrão sem desconto e sem acumulação com outras promoções.
- Congelar o valor efetivamente pago por item, distribuindo centavos/taxas de forma determinística e fechando com o total da cobrança.
- Após geração de cobrança, quantidade/preço não são editados silenciosamente: tratar cancelamento/substituição/reconciliação antes de uma nova intenção de compra.
- Repetição do checkout/webhook não pode gerar N ingressos novamente ou liberar N vagas mais de uma vez. Redução de quantidade não altera retroativamente preços dos itens já confirmados.

#### Participantes, distribuição e portaria

- No MVP, identificar participantes antes da confirmação da compra, com lista manual e rascunho recuperável. Nome completo por pessoa e demais dados apenas quando necessários; não exigir conta individual de todos.
- Nomeação após pagamento e importação de planilha ficam como evolução explicitada. Nomeação tardia exige estado “pago, aguardando identificação”, prazo e QR bloqueado até cumprir a regra; não devolver vagas pagas apenas por falta de nome.
- Se houver importação, apresentar prévia, erros por linha e confirmação. Nunca criar membros automaticamente nem deduplicar destrutivamente apenas por nomes iguais.
- O responsável pode portar os ingressos individuais da própria compra. Distribuição/claim de um ingresso deve usar autorização e prova de posse; criar/associar conta de participante é uma ação separada.
- Distinguir convite pendente, correção cadastral e transferência concluída. Na conclusão, invalidar o QR/acesso anterior atomicamente; bloquear transferência de ingresso já usado e resolver corridas com cancelamento ou entrada. O comprador mantém recibo e acompanhamento financeiro, mas o painel do pedido não deve reexpor o novo QR após claim/transferência concluída, salvo delegação expressamente autorizada pelo titular.
- Código da caravana serve para localizar o grupo em uma consulta autorizada. Não é um QR que autoriza a entrada de todos nem marca toda a lista como presente.
- Preservar validação por ingresso, evento, tenant e unidade. O painel pode mostrar “18 de 25 entraram”, sem substituir o check-in individual.
- Link da LP, convite de adesão e link privado de ingresso têm finalidades e permissões distintas. A lista da caravana não é pública.

#### Cancelamento e pagamento

A cobrança central tem itens identificados. Na primeira entrega, permitir solicitação de desistência/cancelamento por participante, com processamento administrativo autorizado quando necessário. Estorno automático parcial depende de homologação do gateway; “solicitação registrada” não equivale a dinheiro devolvido.

Invalidar somente os ingressos efetivamente cancelados, liberar a quantidade correspondente uma vez e devolver valores conforme o preço efetivamente pago e a política validada. Não obrigar o cancelamento de toda a caravana para tratar uma pessoa nem cobrar retroativamente os demais porque o grupo ficou abaixo do mínimo de desconto. Reembolsos acumulados não podem exceder o valor recebido.

A compra central confirma o conjunto pela cobrança correspondente. A adesão individual confirma cada pedido separadamente. Em ambos os modelos, valem expiração, pagamento tempestivo com webhook atrasado, pagamentos tardios e reconciliação previstos neste plano.

#### Compatibilidade da API

O PWA atual espera resposta singular e possui fallback que fabrica identificadores/QR quando campos faltam. Não devolver apenas uma lista nova para esse cliente e não apresentar ingresso inventado em novos fluxos.

Criar contrato versionado de pedido com itens/participantes/ingressos, ou adaptador explicitamente versionado. Preservar o checkout individual legado durante a transição; só disponibilizar o fluxo de caravana para clientes e backend compatíveis. Resposta incompleta/falha recebe tratamento de erro ou recuperação do pedido real, sem inventar ID/QR ou cobrar apenas uma vaga enquanto a interface promete N.

## 6. Motor de compra e pagamento

PWA e LP devem utilizar o mesmo serviço de domínio para oferta, reserva, preço e emissão, tanto para compra individual quanto para caravana, mesmo que tenham rotas de entrada/autenticação distintas.

```mermaid
flowchart LR
  A[PWA identificado] --> C[Oferta e reserva no servidor]
  B[LP e comprador verificado] --> C
  C --> D{Valor}
  D -->|Gratuito| E[Confirmar inscrição]
  D -->|Pago| F[Criar cobrança real]
  F --> G[Aguardar confirmação verificada]
  G --> E
  E --> H[Disponibilizar ingresso]
  H --> I[Validar entrada]
```

### Integridade da compra

- Reserva temporária, com preço em centavos, moeda, evento/categoria/lote, itens/participantes, vínculo de caravana quando houver e condições congelados no pedido.
- Prazo visível, definido no servidor e compatível com o vencimento real da cobrança. Validar o suporte do gateway antes de prometer uma reserva de 10 ou 15 minutos.
- Reserva e baixa de disponibilidade atômicas para a quantidade inteira do pedido; conferir o resultado da atualização. Compras individuais e caravanas disputam o mesmo estoque sem concluir reservas acima da capacidade.
- Chave idempotente por intenção de compra e contexto do comprador/organização. Repetição por timeout ou clique duplo retorna o mesmo pedido; o mesmo identificador com dados incompatíveis recebe conflito.
- Não manter a transação de banco aberta durante chamada externa ao gateway. Persistir a intenção e usar operação correlacionada/reexecutável, com compensação quando necessário.
- Auditoria transacional ou outbox consistente. Evitar retornar erro depois de confirmar uma compra apenas porque o log posterior falhou, induzindo duplicação no retry.

### Pagamento real

O fluxo atual de Eventos não cria a cobrança nem processa sua confirmação. A integração Asaas localizada reconcilia propostas/assinaturas SaaS; isso não comprova recebimento de ingresso pela igreja.

**Decisão do usuário em 15/12:** recebimento centralizado pela plataforma. Tarifas do gateway ficam com o Faith Hubs; a igreja paga somente um percentual fixo configurado no ambiente pelo SUPERADMIN. O percentual é congelado por pedido/item, aplicado sobre o valor efetivamente vendido após desconto, sem taxa adicional automática ao comprador. O líquido da igreja não sofre uma segunda dedução da tarifa do gateway. Mudanças de percentual não recalculam vendas anteriores.

Foi implementado adaptador Asaas com receptor central global e segredo dedicado ao domínio Eventos; não há fallback para credenciais de assinatura SaaS. Política de recebimento nasce desativada e sem percentual definido, e receptor não é criado automaticamente. Configuração financeira e homologação reais continuam obrigatórias. O livro de liquidação registra valor vendido, comissão, líquido, estornos e retenções para revisão. Repasse bancário automático e sua periodicidade não foram definidos nem implementados; a interface não deve confundir líquido calculado com saldo disponível ou transferência executada.

Se o Asaas for o provedor escolhido, adaptar a integração ao domínio de pedidos de evento: IDs de cliente/cobrança, referência externa própria, autenticação do webhook, correlação por tenant/pedido/valor/moeda e processamento idempotente. A documentação do provedor diferencia criação de cobrança e pagamento confirmado e exige tolerar notificações repetidas: [cobranças](https://docs.asaas.com/docs/guia-de-cobrancas), [webhooks](https://docs.asaas.com/docs/webhooks-e-eventos).

MVP recomendado: gratuito e Pix efetivamente integrado. Cartão só entra após implementação e homologação específicas; o código atual o rejeita. Não anunciar cartão ou confirmação instantânea como funcionalidade pronta.

### Estados e exceções

Separar estado de pedido/pagamento/reserva do estado de uso do ingresso. Ingresso pendente não deve ser apresentado como entrada liberada; gratuito confirmado não representa receita. Emitir/disponibilizar QR utilizável somente quando houver direito de entrada.

Reservas expiradas/canceladas devolvem capacidade uma única vez. Webhooks duplicados, antigos ou fora de ordem não podem emitir ingresso, liberar vagas ou registrar pagamento em duplicidade.

Pagamento recebido após a expiração precisa de reconciliação explícita. Se a vaga já foi reutilizada, não emitir acima da capacidade nem recalcular preço silenciosamente: registrar exceção, informar o comprador e encaminhar solução/estorno pelo processo homologado.

Distinguir pagamento efetivamente realizado fora do prazo de pagamento realizado no prazo cujo webhook chegou atrasado. Usar os dados de tempo e estados efetivamente fornecidos/homologados pelo provedor, sem presumir precisão que sua API não entrega. Antes de liberar a reserva associada a uma cobrança, reconciliar seu estado e vencimento; falha de comunicação não equivale a ausência de pagamento. Se uma corrida entre sistemas já tiver liberado a vaga, tratar a exceção de capacidade sem penalizar silenciosamente o comprador nem emitir acima do limite.

Desligar novas vendas não deve interromper webhooks, conciliação ou acesso seguro a compras já realizadas. Separar o direito de operar/vender do acompanhamento pelo titular de um pedido existente.

## 7. Página pública e modelo inicial

### Endereço e compartilhamento

Proposta de rota: `/e/{igreja}/{evento}`, em domínio público da plataforma. Exemplo ilustrativo: `/e/minha-igreja/conferencia-2027`. O domínio/roteamento definitivo será definido na preparação técnica; a rota foi implementada localmente; seu runtime e roteamento ainda precisam de publicação autorizada.

- Resolver igreja e evento no servidor; o link não contém dados pessoais, pedido, QR do ingresso ou token privado.
- Gerar o endereço ao preparar a LP e liberá-lo para compartilhamento quando a publicação estiver válida.
- Botões “Copiar link” e “Abrir página publicada”, com identificação da versão publicada.
- Atualizar conteúdo sem trocar o link. Se o slug mudar, manter alias/redirecionamento seguro para o mesmo evento; não reaproveitar a URL antiga para outro evento.
- Página encerrada deve apresentar o estado das inscrições e orientar quem já comprou. Despublicação não apaga pedidos e ingressos.

### Modelo padrão sugerido

| Bloco | Conteúdo/editabilidade |
| --- | --- |
| Identidade | Marca da igreja e identificação do evento. |
| Capa e chamada | Imagem, título, subtítulo, data/local e botão principal. |
| Sobre | Textos e destaques do evento. |
| Vídeo | Incorporação de URL de provedor permitido, com capa e descrição. |
| Programação | Itens de agenda e, se aplicável, participantes/convidados. |
| Galeria | Imagens, legendas e texto alternativo. |
| Ingressos | Tipos/categorias, lote atual, preço, disponibilidade e escolha individual/caravana quando habilitada. |
| Localização e contato | Endereço, orientações e contato da organização. |
| Perguntas frequentes | Perguntas/respostas editáveis. |
| Rodapé | Organização responsável, condições e acesso seguro a compras. |

O modelo já nasce preenchido com os dados do evento. A igreja altera conteúdo, imagens, vídeo, cores, ordem e visibilidade dos blocos opcionais. Dados oficiais, preço, disponibilidade e ação de compra permanecem ligados ao cadastro e ao motor de vendas, evitando duas fontes de informação.

Usar layout próprio da igreja/evento. Não carregar automaticamente cabeçalho comercial, CTA de contratar Faith Hubs ou WhatsApp de vendas da plataforma dentro da compra de ingresso.

### Editor e publicação

Fluxo: **modelo → editar → salvar rascunho → prévia desktop/celular → publicar**. Edições posteriores não substituem a página pública até nova publicação.

Reutilizar os padrões existentes do personalizador do PWA: revisão esperada/CAS, histórico, restauração, modelos e prévia. Criar documento versionado próprio por organização/evento, com schema e ativos associados; não misturar com a configuração visual global do PWA.

Começar com edição por blocos. Oferecer reordenação acessível também por botões, além de arrastar. Não aceitar HTML, JavaScript ou iframes arbitrários. Texto rico exige sanitização e URLs/provedores validados, conforme [orientação de prevenção de XSS da OWASP](https://cheatsheetseries.owasp.org/cheatsheets/Cross_Site_Scripting_Prevention_Cheat_Sheet.html).

Prévia de rascunho deve exigir sessão autorizada ou link específico, temporário e somente de leitura, sem indexação nem compras reais. Restaurar uma revisão de conteúdo não restaura preços antigos, estoque ou estados financeiros.

### Mídias e compartilhamento social

Corrigir primeiro o contrato do upload de Eventos e seu escopo de organização. Exigir propriedade da mídia, limites de tamanho/tipo, validação no servidor e chave de armazenamento segregada por tenant/evento.

A capa suporta até oito imagens enviadas, com ordem e texto alternativo editáveis, navegação manual por botões, teclado e toque e sem rotação automática. O primeiro quadro é usado no SSR e no compartilhamento social. Vídeo na capa foi adiado por decisão do usuário; blocos de vídeo já existentes permanecem separados.

Nos blocos independentes, priorizar imagens enviadas e vídeo incorporado de provedores permitidos. Upload e processamento próprios de vídeos pesados podem ser uma evolução, sem prometer que upload MP4 isolado já equivale a uma plataforma de vídeo.

Título, descrição e imagem de compartilhamento precisam funcionar ao colar o link em mensageiros. O site atual pré-renderiza rotas fixas: definir renderização dinâmica/SSR ou mecanismo equivalente para HTML e metadados por evento. Publicar/editar evento não pode exigir um deploy técnico do site a cada vez.

Separar cache do conteúdo publicado da consulta de oferta/estoque. A cópia antiga de uma página nunca pode autorizar uma compra inválida.

## 8. Flags e direitos de acesso

Chaves abaixo estão implementadas no catálogo/fallback do código, com migração aditiva preparada. Nenhuma flag foi cadastrada ou ativada em banco real nesta etapa. As novas chaves nascem falsas.

| Controle | Papel proposto | Padrão/limite |
| --- | --- | --- |
| `events.commerce_v2` nova | Núcleo versionado de pedidos, reservas e compras individuais/coletivas. | Falsa; pré-requisito dos novos checkouts, caravanas e automação. |
| `events.module_enabled` existente | Acesso base ao módulo; inclui gestão das datas já previstas dos lotes. | Preservar contrato e resolução atuais. |
| `events.paid_ticketing` existente | Permissão de ingresso pago, também no backend. | Exigir quando valor for maior que zero, junto de gateway operacional. |
| `events.lot_auto_transition` nova | Disponibilidade da automação. | Falsa; ativação por tenant/ambiente e opção adicional no evento. |
| `events.public_pages` nova | Criar/publicar/exibir a LP pública. | Falsa; depende do módulo e publicação válida do evento/página. |
| `events.public_checkout` nova | Iniciar novas inscrições/compras pela jornada pública. | Falsa; não interrompe obrigações de pedidos já existentes. |
| `events.page_builder` nova | Edição avançada por blocos. | Falsa; depende de páginas públicas. Desligar edição não apaga rascunhos/histórico; política de versões já publicadas deve ser explícita. |
| `events.hero_carousel` nova | Carrossel de até oito imagens na capa. | Falsa; depende de páginas públicas. Desligada, conserva as imagens e exibe apenas a primeira. |
| `events.caravan_sales` nova | Criação e compra centralizada por caravana. | Falsa; módulo, opção no evento e clientes/API compatíveis. Compra paga exige direito e gateway; LP exige também seus controles públicos. |
| `events.caravan_individual_signup` nova | Adesão à caravana por pedidos individuais. | Falsa; depende de caravanas, comércio e página/checkout públicos publicados para novas adesões, inclusive pelo PWA. |

Consumir flags no Studio/PWA por `useFeatureFlags()` e impor as mesmas dependências no backend. Uma tela escondida não substitui a validação da rota. Uma identidade externa autenticada não pode usar a rota interna do PWA como atalho para contornar o desligamento das novas vendas públicas.

O contrato comercial atual usa allowlist: flags desconhecidas podem ser resolvidas como falsas. Definir elegibilidade, catálogo, fallbacks e revisão contratual/provisionamento compatíveis. Inserir uma linha em `tenant_feature_flags` não é suficiente. Não alterar preços de planos nem conceder módulos não contratados nessa entrega.

Mapear e migrar o uso do checkout `GUEST` legado para a mesma política, sem manter uma rota antiga que drible os controles novos. Preservar recuperação e histórico de compras existentes.

Desligar novas compras de caravana/adesões não apaga grupos, reduz pedidos a um ingresso, invalida ingressos pagos nem impede atendimento/reconciliação existentes. Aplicar autorização por titularidade de pedido/item e vínculo limitado de coordenador, não pelo nome do grupo ou posse do convite.

## 9. Segurança e dados

- Escritas administrativas com `requireAuth`, `enforceRole` e `enforceTenant`; validar vínculo da unidade e do evento em toda operação.
- O acesso privado do comprador também exige identidade verificada e escopo de tenant/titularidade. Se os helpers atuais pressupõem um membro da igreja, separar autenticação de identidade e autorização operacional; não fabricar um perfil `MEMBER` ou outro papel administrativo para fazer o comprador passar nos guards existentes.
- As funções atuais admitem perfis específicos de gestão e portaria. Revisar publicação de LP/preço/financeiro por capacidade explícita, sem conceder administração geral a comprador nem herdar permissões só pelo nome/hierarquia do perfil.
- Consultas e comandos com escopo de organização e unidade quando aplicável; validar também a propriedade de lote, pedido, ingresso, revisão e mídia.
- Checkout público, cadastro, recuperação e uploads com rate limit. Limitar reservas pendentes por identidade/evento para reduzir bloqueio abusivo de vagas.
- Auditar preços, capacidade, validade, transições automáticas, publicação/restauração, inscrições e mudanças financeiras. Registros devem identificar ator ou processo, tenant e motivo.
- Webhook com autenticação própria do provedor; resolver tenant por correlação persistida, sem confiar no `organization_id` recebido no corpo. Preservar a integração SaaS ao adicionar o domínio Eventos.
- Cadastro mínimo para inscrição, validação de titularidade e tratamento de dados sensíveis apenas quando necessários. Participar de um evento não deve inscrever automaticamente a pessoa em comunicações ou classificá-la como membro pastoral.
- Não expor listagem de compradores, telefone, CPF, e-mail ou códigos de ingresso em payload/HTML público, metadados, analytics ou logs de divulgação.
- Com vendas ou inscrições, preferir cancelar/arquivar a excluir evento/lote e perder histórico. Estorno e cancelamento são operações próprias, não efeitos implícitos de apagar conteúdo.

## 10. Dados e componentes propostos

Modelo lógico a detalhar na implementação, reutilizando o que for compatível:

| Área | Estrutura necessária |
| --- | --- |
| Eventos/lotes | Datas existentes confirmadas no schema; fuso, modo manual/automático, categorias, posição, pausa/arquivamento e rastreio de transição. |
| Oferta e reserva | Versão/condições da oferta, reserva com expiração, quantidade e controles de consumo/liberação. |
| Compra | Comprador verificado, pedido com N itens/participantes, preços/descontos/taxas em centavos, idempotência e referência do provedor. |
| Caravana | Grupo por organização/evento, nome/origem opcional, responsável, modalidade, vínculos de pedidos/participantes e permissões de acompanhamento. |
| Pagamento | Cobranças, eventos recebidos/processados, correlação e exceções/reconciliação. |
| Ingresso | Um ingresso por participante, vínculo ao item/grupo quando houver, titularidade/delegação, QR/código únicos e autorização de consulta; emissão e uso separados da cobrança. |
| LP | Identidade pública/slug, documento versionado, rascunho/publicado, revisão e histórico. |
| Mídia | Organização/evento, propriedade, validação e referências de uso nas versões. |

Migrações aditivas, com inventário prévio e recuperação específica. Não reescrever migrations antigas, recalcular preços históricos, transformar ingressos antigos em pagamentos confirmados nem expirar em massa pendências sem avaliar os dados reais.

## 11. Fases e dependências

| Fase | Entrega concreta | Condição para avançar |
| --- | --- | --- |
| 0 — Preparação | Conferir schema/topologia, identidade, contratos/flags, gateway/recebedor, pedidos N, limites, desconto, titularidade e cancelamento parcial; fechar reserva/virada. | Contratos técnicos e decisões de produto documentados; prova isolada de autenticação, cobrança coletiva e recuperação por item. |
| 1 — Lotes confiáveis | Datas/fuso no Studio, sequência por categoria, pausa/arquivamento, correção da seleção por preço/esgotamento e preparação/simulação da automação opcional. | Mesma disponibilidade no PWA e no backend; legado preservado; limites testados. A ativação automática depende do núcleo de reservas e consumo confirmado da fase 2. |
| 2 — Compra unificada e caravanas | Identidade, pedidos individuais/coletivos, entidade de caravana, reserva N, cobrança central, confirmação, N ingressos, recuperação/cancelamento por item e API versionada; corrigir upload/guards. | Jornadas gratuita e paga, individual e coletiva, comprovadas em ambiente isolado/sandbox; sem QR inventado ou duplicado. |
| 3 — Página, editor e jornada da caravana | Rota pública, modelo/blocos, publicação e compartilhamento; opção de compra em grupo, formulário de participantes e área segura da caravana/comprador. | Organizador publica sem deploy técnico; compra individual/caravana pelo PWA e LP, com responsável distinto dos participantes. |
| 4 — Integração e piloto | Testes cruzados, grupos concorrentes, API antiga/nova, cancelamentos, portaria individual, migrações/infra e ativação por tenant. | Critérios de aceite, monitoramento e recuperação aprovados, incluindo caravana realista com N pessoas sintéticas. |
| 5 — Adesão individual à caravana | Convite seguro, associação de pedidos individuais, painel agregado e regras comerciais próprias; ativação separada. | Cada integrante paga/acessa seu ingresso; coordenador não recebe privilégios de comprador ou acesso a terceiros. |

O editor e a página podem ser desenvolvidos em paralelo ao motor de compra depois de fechar os contratos da fase 0. A liberação da venda pública depende da conclusão financeira/identidade da fase 2. Personalização básica e compra centralizada por caravana fazem parte da primeira experiência pública; construtor livre, cartões e campanhas avançadas não devem atrasar esse núcleo. A modalidade de adesão individual da fase 5 está implementada localmente; não equivale à conclusão do piloto ou à ativação em produção.

A flag de avanço automático permanece desligada até a integração entre lotes, reservas, expiração e vendas confirmadas estar validada. Entregar os campos de configuração na fase 1 não comprova automação pronta para produção.

Para estimativa de calendário, decompor o backlog após a fase 0. A ausência atual de pagamento e recuperação externos impede tratar o trabalho como uma simples mudança de formulário ou uma LP de poucas horas. Não vincular esta proposta ao prazo da publicação anterior do menu.

## 12. Critérios de aceite

| Cenário | Resultado esperado |
| --- | --- |
| Início/fim exatos, fuso e mudança de dia | Backend e interface concordam; lote vencido nunca recebe nova reserva. |
| Lote barato esgotado com próximo elegível | Resolver pela sequência/categoria, sem bloqueio causado por ordenação de preço. |
| VIP e Geral simultâneos | Virada independente por categoria. |
| Últimas vagas reservadas, ainda sem pagamento | Mostrar reserva provisória; aplicar a política definida sem encerramento indevido ou venda acima do limite. |
| Última vaga em duas compras simultâneas | Uma reserva válida; resposta coerente para a outra. |
| Dois grupos disputam o saldo | Reserva N integral ou conflito; nenhuma baixa parcial, ultrapassagem de capacidade ou dupla emissão. |
| Grupo pede dez com sete vagas | Oferta/alternativas e reconfirmação; sem completar silenciosamente no próximo lote. |
| Responsável não participa; integrantes sem conta | Comprador/participantes separados, sem e-mail/CPF replicados ou membro criado automaticamente. |
| Desconto, taxa e centavos em N itens | Total do pedido e valores pagos/estornáveis por item reconciliados; sem cobrança retroativa dos demais após desistência. |
| Entrada parcial da caravana | Apenas o ingresso validado muda para usado; código do grupo não marca todos presentes. |
| Transferência concorrente com uso/cancelamento | Operação atômica, elegibilidade conferida, acesso anterior invalidado quando concluída e sem dois QRs válidos. |
| Cancelamento de um participante | Somente os itens autorizados são invalidados/liberados; restituição segue estado financeiro real, sem cancelar o restante do grupo. |
| Acesso por convite ou coordenador de outro grupo | Dados privados e QRs negados; vínculo limitado ao evento/tenant e permissões concedidas. |
| PWA/API antigos e novos durante rollout | Legado de uma pessoa preservado; novo pedido N exige contrato compatível, sem fabricar ingresso ou cobrar uma unidade por N prometidas. |
| Adesão individual: um pagamento falha | Pedidos confirmados de outras pessoas continuam válidos; totais do grupo distinguem intenção, pendência e confirmação. |
| Mudança de lote/preço com página aberta | Nova oferta e reconfirmação antes de reservar/cobrar. |
| Reserva válida atravessando a virada | Preservar o preço contratado até seu prazo. |
| Retry e resposta perdida | Mesmo pedido/cobrança; nenhuma dupla baixa ou emissão. |
| Webhook repetido/adulterado/fora de ordem | Rejeição ou processamento seguro, sem duplicar efeitos. |
| Pagamento tardio e reserva expirada | Reconciliar sem exceder capacidade; exceção e solução rastreáveis. |
| Pagamento no prazo com webhook atrasado | Distinguir os tempos de pagamento e recepção, reconciliar antes de liberar vagas e tratar eventual conflito sem cobrança adicional ou emissão acima da capacidade. |
| Conta nova ou existente | Compra recuperável; sem duplicar identidade ou criar vínculo pastoral indevido. |
| Tentativa de consultar ingresso de terceiro | Acesso negado mesmo conhecendo e-mail/telefone/ID. |
| Lote removido da gestão ou evento com histórico | Arquivamento/cancelamento explícito; nova oferta suspensa e histórico preservado. |
| PWA e LP | Mesmo preço/oferta/regras e registro de compra, sem redigitação desnecessária. |
| Rascunho, despublicação e edição concorrente | Rascunho não público; versão publicada preservada até nova publicação; conflito de revisão tratado. |
| Texto, imagens e vídeo | Conteúdo permitido renderiza; XSS, mídia de outro tenant e URL indevida são recusados. |
| Compartilhamento | Link estável abre evento correto e entrega título/imagem em mensageiros; nenhum dado privado no link. |
| Flag desligada, plano sem direito, outra unidade | Backend aplica restrição; validade e integridade de compras existentes continuam protegidas. |

Após alterações de código: tipagem backend, build Studio e build PWA obrigatórios; testes backend e build site quando afetados, além de testes significativos de reserva, pagamento, isolamento e navegador. Usar dados sintéticos/sandbox, sem cobranças, convites ou alterações de membros reais para testar.

## 13. Publicação e recuperação

Seguir o [fluxo formal do projeto](FLUXO_IMPLEMENTACAO_E_PUBLICACAO.md). Esta implementação local não executa publicação, migração real ou ativação de flags.

Inventariar rotas/handlers reais das duas APIs. Rotas novas, jobs, DNS/hosting e permissões precisam de análise de infraestrutura: atualizar apenas o código de uma Lambda não cria uma rota ausente. Não usar deploy Serverless completo como sincronização automática.

Sequência proposta: schema aditivo compatível → backend com controles e processamento → Studio/PWA/site afetados → LP piloto, inicialmente gratuita se necessário → pagamento em sandbox e validação autorizada → ativação paga/expansão por escopo. Os stages legados `dev` e `prod` não são homologação isolada.

Manifestos com SHAs, gates, autorização específica, backup e reversão por componente. Desligar novas páginas/vendas/automação é contenção; não apagar pedidos, desfazer pagamentos, remover trilha de auditoria ou parar confirmação de cobranças existentes. Recuperação de layout/publicação não equivale a recuperação financeira.

## 14. Decisões de produto a validar na revisão

1. Adotar avanço por validade e esgotamento confirmado, com tratamento separado para reservas temporárias. Permitir escolher o gatilho por evento.
2. Adotar cadastro/identidade verificada antes da primeira compra externa; deixar compra sem conta para etapa própria.
3. **Definido pelo usuário:** recebimento central pelo Faith Hubs, tarifas absorvidas pela plataforma e percentual fixo configurável por ambiente para a igreja. Adaptador Asaas preparado; homologação, percentual efetivo, conta/segredo central e procedimento de repasse continuam pendentes antes de ativar pago.
4. Adotar editor por blocos com modelo padrão e personalização de conteúdo/mídia/ordem/cores. Avaliar edição de layout mais livre após validar essa experiência.
5. Incluir compra centralizada por caravana no primeiro lançamento: um responsável, N participantes e N ingressos. Adesão com pagamento individual está implementada localmente e mantém pedidos e pagamentos independentes.
6. Definir mínimo/máximo e eventual desconto por pedido, política de substituição e atendimento de cancelamento parcial; não exigir conta de todos os participantes. Nomeação posterior e importação de planilha ficam como evoluções próprias.
7. Cupons genéricos, formulários avançados, domínio próprio e análises de conversão continuam como evoluções, com escopo próprio.

## 15. Evidências e referências

Benchmark de mercado incorporado em 15/12: [compras coletivas e caravanas em oito plataformas](BENCHMARK_CARAVANAS_TICKETEIRAS_BRASIL_2026-12-15.md), com links oficiais, limites de evidência, distinção entre compra central e delegação e recomendações específicas.

Arquivos inspecionados, relativos à raiz do ecossistema; linhas indicam a versão local avaliada:

| Referência | Localização |
| --- | --- |
| Datas previstas no schema | `faith-hub-backend/create_events_tables.js:27` |
| Cadastro, tenant, capacidade, salvamento de lotes e auditoria | `faith-hub-backend/src/functions/events.ts:128`, `:184` |
| Checkout, filtros de datas, GUEST e estados iniciais | `faith-hub-backend/src/functions/tickets.ts:17` |
| Carteira e passaporte com titularidade | `faith-hub-backend/src/functions/tickets.ts:70`, `:225` |
| Allowlist comercial de flags | `faith-hub-backend/src/services/planCatalog.ts:109` |
| Direitos existentes de Eventos | `faith-hub-backend/src/config/commercialPlans.json` |
| Reconciliação existente de proposta SaaS | `faith-hub-backend/src/services/asaasReconciliationService.ts:25` |
| Upload autenticado e URLs retornadas | `faith-hub-backend/src/functions/uploads.ts:39`, `:103` |
| Formulário atual, lotes e upload do Studio | `faith-hub-web/src/modules/Events.tsx:53`, `:260`, `:528` |
| Modelo de editor/rascunho/publicação | `faith-hub-web/src/modules/pwa-experience/PwaExperienceEditor.tsx:371`, `:671`, `:1085` |
| Revisões e publicação de personalização | `faith-hub-backend/src/services/pwaExperienceService.ts:105`, `:212` |
| Compra no PWA | `faith-hub-pwa/src/pages/Events.tsx:232` |
| Entrada autenticada de Eventos | `faith-hub-pwa/src/v2/AppContentV2.tsx:288` |
| Cadastro automático de membro no contexto atual | `faith-hub-pwa/src/context/AuthContext.tsx:102` |
| Página comercial e shell do site | `faith-hub-site/src/App.tsx:67`, `:86`; `faith-hub-site/src/pages/EventosIngressosPage.tsx` |
| Pré-renderização de rotas fixas | `faith-hub-site/prerender.js:7` |

Referências externas consultadas em 15/12/2026: [Asaas — guia de cobranças](https://docs.asaas.com/docs/guia-de-cobrancas), [Asaas — webhooks e eventos](https://docs.asaas.com/docs/webhooks-e-eventos), [OWASP — prevenção de XSS e sanitização](https://cheatsheetseries.owasp.org/cheatsheets/Cross_Site_Scripting_Prevention_Cheat_Sheet.html). Servem à proposta técnica; não comprovam integração implantada no Faith Hubs.
