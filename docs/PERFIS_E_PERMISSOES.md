# Perfis e permissões de usuários

Revisão de 02/12/2026. Esta correção alinha o cadastro, a normalização e os atalhos da interface; não cria perfis, migra usuários ou ativa funcionalidades de tenants.

## Modelo de autorização

Cada usuário tem um perfil principal em `members.role`, uma organização e unidades autorizadas em `campus_id`/`campus_ids`. Funções complementares ficam em `operational_permissions`. Contrato e feature flags continuam sendo condições adicionais de disponibilidade.

| Perfil canônico | Uso | Limite de abrangência |
| --- | --- | --- |
| SUPERADMIN | Administração da plataforma | Pode administrar tenants diferentes pelas rotas autorizadas |
| PASTOR | Gestão pastoral e administrativa | Sua igreja e unidades concedidas |
| ADMIN | Administração da igreja | Sua igreja e unidades concedidas |
| TREASURER | Tesouraria e relatórios financeiros | Sua igreja e unidades concedidas |
| LEADER | Gestão de grupos e equipes | Vínculos e unidades conferidos pelos módulos; registro de reunião exige liderança do grupo |
| VOLUNTEER | Atuação operacional | Módulos, vínculos, unidades e permissões exigidos pela operação |
| MEMBER | Uso pessoal do aplicativo | Próprios dados e participações autorizadas |

A ordem MEMBER < VOLUNTEER < LEADER < TREASURER < ADMIN < PASTOR < SUPERADMIN limita a concessão de perfis. Não representa herança automática de permissões em rotas. O autorizador mantém listas explícitas por operação; SUPERADMIN conserva seu tratamento especial. A interface filtra opções de concessão, mas o backend continua sendo a autoridade.

O responsável inicial por um tenant recebe ADMIN no provisionamento. OWNER não é um perfil canônico. Visitante continua sendo uma categoria de cadastro/acolhimento; o alias VISITANTE é compatível com MEMBER na autenticação. Não há mudança nas categorias ou indicadores de visitantes nesta entrega.

## Compatibilidade e unidades

As três aplicações usam o mesmo catálogo em `src/config/userRoles.ts`. Os testes de cada aplicação validam seu uso. Os arquivos devem ser mantidos equivalentes quando houver uma revisão futura do catálogo.

- “Pastor de Unidade” e “Pastor Regional” normalizam para PASTOR. O primeiro acessa a unidade autorizada; o segundo, somente as unidades concedidas. O nome não concede acesso global nem adiciona unidades.
- “Tesouraria” e “Tesoureiro” normalizam para TREASURER; “Líder de Célula” para LEADER; “Voluntário” para VOLUNTEER. Aliases Master existentes continuam exclusivos de SUPERADMIN.
- Convites e edições enviam chaves canônicas. Valores reconhecidos já existentes são corretamente selecionados no formulário; um valor desconhecido é exibido como perfil atual e não é silenciosamente convertido em MEMBER ao salvar outros dados.
- Nos convites, “Todas as Unidades” significa selecionar as unidades cadastradas, enviadas explicitamente ao backend. Não acrescenta unidades futuras nem ultrapassa a abrangência do operador.
- STAFF, EDUCADOR e OBREIRO não recebem privilégios implicitamente. Atalhos de liderança no PWA usam o perfil e o identificador real do líder, sem comparações por nome ou e-mail.

## Matriz por área

| Área | Perfis/regras existentes preservados | Condições adicionais |
| --- | --- | --- |
| Organizações e propostas globais | Operações de plataforma exigem SUPERADMIN; consultar regra específica de cada rota | Tenant quando aplicável |
| Configurações e flags do tenant | SUPERADMIN, PASTOR, ADMIN | Tenant, ambiente, unidades e contrato |
| Finanças | SUPERADMIN, PASTOR, ADMIN, TREASURER | Unidade, contrato, flags; membro só submete contribuição pendente no fluxo específico |
| Pequenos grupos | Liderança: SUPERADMIN, PASTOR, ADMIN, LEADER | Tenant/unidade e vínculo exigido pela operação; ofertas mantêm sua própria flag |
| Secretaria | SUPERADMIN, PASTOR, ADMIN, TREASURER, LEADER, VOLUNTEER | Permissão funcional específica, módulo e recurso habilitados |
| Estoque: consulta | Perfis elegíveis do módulo; tesouraria possui consulta privilegiada | `inventory.view` para operadores não privilegiados, unidade e flags |
| Estoque: alteração | Perfis elegíveis do módulo | `inventory.manage` salvo SUPERADMIN/PASTOR/ADMIN; unidade, flags e auditoria |
| Kids: operação | SUPERADMIN, PASTOR, ADMIN, LEADER, VOLUNTEER | Regras de segurança da operação, tenant/unidade e módulo |
| Portaria de eventos | Perfis anteriores e TREASURER | Validação do ingresso, tenant/unidade e módulo |

Secretaria e estoque já aplicam permissões funcionais no backend. Kids e portaria ainda possuem operações baseadas em listas de perfis; as seleções operacionais do PWA organizam os atalhos e não devem ser descritas como uma barreira adicional em todas as APIs. Esta correção não altera essas regras de domínio nem transforma um MEMBER em operador por receber um texto em `operational_permissions`.

## Validação e publicação

Validar normalização, concessão sem escalada, convites/edições canônicas, preservação de tenant/unidades, auditoria e atalhos do PWA com fixtures isoladas. Executar tipagem backend, testes backend e builds Studio/PWA. Não enviar convites reais para testar.

O proprietário autorizou nesta conversa, em 02/12/2026: “Siga com a publicação em produção por favor.” O escopo é publicar esta correção no backend, Studio e PWA, sem migração de papéis, alteração de flags, concessões administrativas ou envio de convites reais. A normalização compartilhada deve ser atualizada em todos os handlers que a consomem, inclusive os dois workers privados de inteligência existentes. O publicador aceita esses workers somente pelos pares exatos de nome/handler inventariados; os demais gates continuam obrigatórios.

Seguir o fluxo e os manifestos de `FLUXO_IMPLEMENTACAO_E_PUBLICACAO.md`, com checkouts limpos e SHAs fixos. Preservar todos os ZIPs anteriores e verificar os checksums antes da primeira atualização. Reversão de código exige o artefato anterior por função e uma nova release dos frontends; não reescrever papéis nem apagar auditoria para reverter. As flags existentes, inclusive ofertas de pequenos grupos, permanecem inalteradas. A avaliação de aliases persistidos deve ser somente por contagens agregadas, sem alterar cadastros para testar.
