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
