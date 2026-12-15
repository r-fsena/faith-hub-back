# Operação de configuração do menu flutuante do Studio

O código do Studio interpreta `navigation_mode` na configuração da flag existente `studio.two_level_navigation`. O script `scripts/set-studio-navigation-mode.cjs` altera apenas essa apresentação em um escopo explícito. Ele não publica aplicações, modifica schema ou atualiza Lambdas. A disponibilidade da navegação continua dependendo do booleano da flag, do contexto de organização/unidade e das permissões existentes.

## Pré-condições

- Seguir [o fluxo formal de publicação](FLUXO_IMPLEMENTACAO_E_PUBLICACAO.md), incluindo autorização específica para produção, escopos de piloto/expansão e recuperação. Uma referência textual no script registra a decisão; não implementa aprovação independente em IAM.
- Publicar e verificar antes o Studio que interpreta a configuração. Os clientes antigos ignoram o novo campo e continuam com a interface anterior.
- Usar Node 22 e identidade operacional confiável, no checkout revisado. Importar o módulo em testes não carrega `.env`, AWS SDK ou conexões. Somente a execução CLI usa o conector administrativo já existente.
- Nunca usar os stages legados `dev`/`prod` como desenvolvimento isolado: ambos atendem produção real. Os exemplos abaixo são instruções para a janela autorizada, não comandos já executados.
- Identificar `organization_id`, `campus_id` e `environment` reais. Para organização inteira, usar `--campus-id none`; para global, exigir `--organization-id global --campus-id none`. Aceitar somente os ambientes `all`, `development`, `staging` e `production`. O rollout desta entrega deve usar `production`; `all` não é uma abreviação de produção.

## Planejar sem gravar

```bash
node scripts/set-studio-navigation-mode.cjs \
  --organization-id ORG_ID \
  --campus-id none \
  --environment production \
  --mode flyout
```

Sem `--apply`, o script lê somente as linhas aplicáveis dessa flag e retorna `operation: PLAN`, `expectedHash`, linha exata anterior, configuração resultante e booleano preservado. Essa saída pode conter configurações internas: armazená-la em evidência privada, não em issues ou documentos públicos.

O plano resolve a ordem de herança usada pelo backend: global, organização, unidade e ambiente. Um novo override copia o booleano efetivo e a configuração efetiva, alterando somente `navigation_mode`. Negativas por tenant/unidade continuam negativas. Uma linha existente preserva `is_enabled`, categoria, descrição e data de criação. Configuração inválida ou linhas duplicadas no mesmo escopo bloqueiam a operação para avaliação.

A conexão usa sessão UTC e lê timestamps com `DATE_FORMAT` como strings SQL com seis casas de precisão. Os hashes e a recuperação não dependem do fuso horário da máquina nem de conversões locais de `Date` do driver. Receipts desse procedimento mantêm esse formato estável; valores de timestamp recebidos como `Date` ou ISO são rejeitados em vez de reinterpretados silenciosamente.

## Aplicar o plano revisado

Acrescentar ao comando de planejamento:

```bash
  --apply \
  --expected-hash HASH_EXATO_DO_PLANO \
  --release-id RELEASE_ID_APROVADO \
  --authorization-reference 'Referência da autorização explícita para este escopo e reversão' \
  --evidence-dir /diretorio-privado/nova-tentativa
```

O diretório pai deve existir; `nova-tentativa` ainda não pode existir. O script cria o diretório com modo `0700` e arquivos novos com `0600`; recusa sobrescrita. O hash é obrigatório e deve vir do plano atual, não ser recalculado para contornar uma divergência.

Dentro de transação e locks, a operação:

1. Confere novamente todas as linhas aplicáveis e o hash do plano, incluindo configurações herdadas.
2. Salva `before.json` antes da primeira escrita. Se não conseguir preservar evidência, não altera dados.
3. Faz merge de `navigation_mode: flyout` ou `sidebar` na configuração efetiva, sem habilitar a flag nem alterar outros flags. Um override ausente é criado com ID determinístico compatível com a API.
4. Verifica a linha gravada e registra `SET_STUDIO_NAVIGATION_MODE` na auditoria, com organização, escopo, release, autorização e hashes anteriores/posteriores.
5. Salva `receipt.json`, com os estados exatos para recuperação, antes do commit. Depois do commit, salva `result.json` e apresenta um resumo sem configurações.

Falha de auditoria, conferência ou gravação da evidência causa rollback da transação. Como arquivo e banco não formam uma transação distribuída, um processo interrompido ou falha no commit pode deixar evidência sem comprovação de conclusão. Conferir o banco e a auditoria antes de retomar. Usar um novo diretório por tentativa e preservar a tentativa anterior para investigação; não apagar uma evidência para repetir cegamente.

Após aplicar, fazer leitura autenticada das flags no escopo e verificar a interface após recarga. O script não força atualização instantânea de abas abertas. Conferir que o booleano e as demais flags, incluindo ofertas de pequenos grupos, permanecem iguais.

## Recuperar exatamente a alteração

Planejamento de recuperação, sem gravar:

```bash
node scripts/set-studio-navigation-mode.cjs \
  --restore \
  --receipt /diretorio-privado/tentativa/receipt.json \
  --organization-id ORG_ID \
  --campus-id none \
  --environment production
```

O receipt precisa ser arquivo regular privado, não symlink, e corresponder ao escopo explícito. A operação confere integridade dos estados e só prossegue quando a linha atual coincide integralmente com a que a entrega gravou. Havendo mudança posterior de administrador, a recuperação é bloqueada: avaliar e reconciliar a nova decisão, sem sobrescrevê-la.

Para aplicar a recuperação revisada, acrescentar `--apply`, o `--expected-hash` retornado por `RESTORE_PLAN`, nova referência de release/autorização e um novo `--evidence-dir`. A recuperação salva seu próprio backup antes de escrever, restaura a linha anterior inteira ou remove somente o override que esta operação criou, verifica o resultado e registra `RESTORE_STUDIO_NAVIGATION_MODE` na mesma transação. Categoria, descrição, operador e timestamps originais são recuperados; o histórico da intervenção permanece na auditoria.

**Recuperação exata e contenção visual são decisões diferentes.** Remover um override temporário ou restaurar `config_payload: NULL` pode voltar a herdar `navigation_mode: flyout` do escopo global atual. Para conter o modo flutuante nesse caso, planejar e aplicar explicitamente `--mode sidebar` no escopo autorizado, com nova evidência. Depois reconciliar a configuração com os responsáveis. Não desligar `is_enabled` da flag principal como primeira medida: isso retornaria ao caminho de navegação sem dois níveis, não à segunda coluna atual.

Nenhuma recuperação deve apagar overrides preexistentes ou sobrescrever uma decisão concorrente. Para falha da aplicação que persista no modo `sidebar`, publicar uma reversão do Studio pelo fluxo formal; não restaurar banco nem liberar autobuild.

## Testes isolados

```bash
node --test tests/studio-navigation-mode.test.cjs
```

Os testes usam uma conexão simulada com transação e estado em memória. Cobrem planejamento sem escrita, merge, preservação do booleano/flags alheios, negativas tenant/campus, separação de ambiente, recuperação de linha existente/ausente, concorrência, duplicatas, configuração inválida e falhas de backup, receipt, auditoria e commit. Conferem também hashes em processos nos fusos UTC, São Paulo e Auckland e a rejeição de timestamps convertidos pelo driver. Não acessam AWS nem banco real.
