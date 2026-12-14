# Navegação do Studio em dois níveis

Implementação local em 14/12/2026. O formato adotado é Lateral dupla: áreas atuais no primeiro nível e destinos da área selecionada no segundo. No celular e no tablet, a lateral principal continua no menu de navegação e o segundo nível usa um seletor. As páginas e seus formulários continuam operando dentro do contexto de organização e unidade.

## Comportamento

- Mantém as nove entradas principais: Início, Inteligência, Pessoas, Equipes & Ministérios, Secretaria, Conteúdo & Comunicação, Loja & Operações, Finanças e Administração.
- No desktop, o primeiro nível inicia recolhido em uma faixa de ícones de 80px. O botão Expandir/Recolher menus permite alternar para os nomes completos. O ícone ativo permanece destacado, e o nome da área continua visível na segunda coluna e no caminho da página. Os botões têm nome acessível e identificação ao passar o ponteiro.
- A preferência de expansão é opcional, armazenada localmente por usuário e igreja. No celular e no tablet, os nomes continuam visíveis dentro da gaveta, independentemente da preferência do desktop.
- Agrupa o Ministério Infantil dentro de Equipes & Ministérios, com seus destinos na segunda coluna e um título de grupo. Não cria uma terceira coluna de navegação.
- Mostra as visões de Inteligência no segundo nível, conforme as mesmas combinações de perfil e flags usadas pelo conteúdo da página. A seleção usa `?tab=intelligence&view=usage`, por exemplo, e acompanha recarregamento e histórico do navegador.
- Mantém abas de trabalho dentro das telas, como Tesouraria, editores e detalhes de células e ministérios.
- Preserva o contexto de unidade. Trocar o destino não altera a unidade selecionada nem os vínculos de usuários.
- Usa um catálogo de destinos e uma política de disponibilidade compartilhados por lateral, segundo nível, busca, favoritos, cartões e limite de renderização. A área Pessoas considera Visitantes e Cuidado pastoral; Equipes continua acessível com apenas Kids ou Escalas habilitados.
- O controle de interface não substitui autenticação, isolamento de tenant/campus ou autorização no backend.

## Feature flag e reversão

Chave: `studio.two_level_navigation`. Padrão: **false**. O Studio consome a chave por `useFeatureFlags()`. A flag controla apenas a disposição da interface; ativá-la não habilita nenhum módulo contratado nem muda perfis de acesso.

O serviço já fornece a chave e a descrição no catálogo mesmo sem registro no banco. O script `migrate_studio_two_level_navigation.js` registra um padrão global desligado em `tenant_feature_flags`, com controle de checksum, transação, lock e auditoria, preservando registros existentes. Esse script foi preparado, mas **não foi executado em nenhum ambiente** nesta implementação.

A flag admite os escopos existentes de tenant, unidade e ambiente. Nos contratos comerciais, permanece um controle de apresentação, sem alterar snapshots de contratação. A ação “Reativar recursos contratados” não ativa automaticamente essa nova navegação.

Quando desligada, permanece a navegação contextual do Studio v2. Uma reversão visual consiste em desligar apenas essa chave no mesmo escopo em que foi ativada. Não exige apagar cadastros, alterar módulos ou reverter dados de negócio. A centralização dos nomes e das regras de disponibilidade vale para ambos os formatos.

Publicação, execução de migração e alteração de flags reais exigem o procedimento de `FLUXO_IMPLEMENTACAO_E_PUBLICACAO.md`, com autorização específica, evidência e reversão. Esta entrega não executa deploy, SQL ou alteração de configuração em produção.

## Prévia local com dados fictícios

No projeto `faith-hub-web`, usando Node 22:

```bash
npm run preview:navigation
```

Abrir `http://127.0.0.1:5194/?tab=membros`.

O servidor escuta somente em `127.0.0.1`. Usa o App real, sessão sintética e respostas locais sob `/__studio-preview`. Não carrega arquivos de ambiente, não configura o endereço de APIs reais e rejeita métodos diferentes de GET com HTTP 405. A autenticação fictícia é um módulo virtual exclusivo desse servidor; não é importada pelo build normal do Studio.

Parâmetros úteis para revisão:

| Parâmetro | Exemplo | Efeito na prévia |
| --- | --- | --- |
| `tab` | `membros` | Destino inicial. |
| `role` | `TREASURER` | Perfil sintético; padrão ADMIN. |
| `navigation` | `off` | Desliga a flag visual na prévia. |
| `scope` | `kids` | Mantém somente Kids entre os módulos, para revisar a entrada de Equipes. |
| `view` | `usage` | Visão de Inteligência quando `tab=intelligence`. |

A prévia serve para revisar navegação e aparência, não para homologar gravações ou integrações dos módulos. APIs simuladas não representam dados nem operação de uma igreja real.

## Validação

Os testes de navegação cobrem alcance dos destinos, dependências de módulo, papéis explícitos, visões de Inteligência, URLs, histórico, flag desligada e responsividade. O teste de navegador bloqueia requisições externas e confirma que a API da prévia rejeita gravações.

```bash
# Studio
npm run test:navigation
npm run test:navigation:browser
npm run build

# Backend
npx tsc --noEmit
npm test

# PWA
npm run build
```

Os testes de backend da flag usam banco simulado e verificam isolamento de tenant, ambiente e unidade, padrão desligado, preservação das permissões contratadas e preservação de overrides na migração. Nenhum teste desta entrega precisa gravar nos stages legados dev/prod.

## Plano da publicação autorizada em 14/12/2026

Autorização do proprietário nesta conversa: “siga com a implementação em produção, vamos avaliar e enxergar oportunidades de ajustes”. Escopo aprovado: Studio com dois níveis e primeiro nível recolhível, suporte da flag no backend e ativação da apresentação em produção. Registro operacional: `FH-NAV-20261214-001`.

O código é publicado somente nas quatro Lambdas individuais de feature flags da API legada e na Lambda consolidada tenantApi da API principal. Os demais consumidores de featureFlagService não precisam da chave de apresentação para autorizar suas funcionalidades: a mudança preserva todos os valores de módulos existentes. A configuração de Lambdas, rotas, IAM, agendas e secrets permanece fora do escopo. O Studio usa manifesto e guard de SHA completo; não há publicação do PWA ou site nesta entrega.

Após verificar o código e o Studio, registrar o padrão global desligado pela migração e ativar somente `studio.two_level_navigation` com `environment=production`, organização global e unidade nula. O resolvedor continua respeitando negativas explícitas de tenant/unidade. A ativação usa `scripts/set-studio-navigation-rollout.cjs`, com backup privado anterior e auditoria transacional. Outros ambientes mantêm padrão desligado. Confirmar que todas as demais flags preservam seus valores e que `cell_groups.offerings` continua desligada.

Reversão inicial: desligar a mesma chave global de produção usando o utilitário, nova evidência privada e auditoria. Caso seja necessária reversão de código, restaurar os dois ZIPs anteriores verificados para as cinco funções, preservando configuração/revisões, e publicar reversão do Studio pelo fluxo com manifesto. Não restaurar banco inteiro nem modificar dados de negócio.

O gate de segurança exigiu atualização compatível do lockfile do Studio: DOMPurify 3.4.17 para 3.5.1, fast-xml-parser 5.11.2 para 5.12.1 e três subdependências. Referências: [DOMPurify](https://github.com/advisories/GHSA-hrxw-jjj6-2g2j) e [fast-xml-parser](https://github.com/advisories/GHSA-7cfw-w2rf-f3jc). Confirmar novamente a auditoria antes de publicar; o fato de um pacote ter sido corrigido não certifica ausência de outras vulnerabilidades.

O lint direcionado aos novos arquivos foi aprovado em instalação isolada. O lint completo conserva dívida anterior: baseline com 330 erros e 61 avisos; candidata com 329 erros e 57 avisos, sem diagnósticos adicionais na comparação por arquivo/regra/mensagem. Não foram desativadas regras ou adicionadas supressões. Os gates oficiais de tipos, builds, testes e auditoria continuam obrigatórios.
