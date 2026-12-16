# Eventos — sincronização do MySQL de produção

**Data:** 16/12/2026. **Release operacional:** `FH-EVENTS-DB-20261216-001`. **Resultado:** esquema aplicado e verificado no MySQL 8.4.8 do RDS existente `faith-hub`, região `us-east-1`.

## Autorização e alcance

O proprietário autorizou nesta conversa: “Certo, do mysql, utilize o nosso banco de produção, só garanta que as ações já foram finalizadas, precisamos sincronizar o fluxo atual.” O impacto e a recuperação foram registrados antes da execução. A confirmação anterior do proprietário sobre avaliação da máquina e rotação de credenciais consta no registro do incidente de 12/11, com atualização em 17/11; não se afirma auditoria forense independente.

Esta operação sincronizou o esquema. Não publicou backend/Studio/PWA/site, não configurou recebedor ou percentual comercial, não criou compras reais e não fez chamadas autenticadas ao Asaas.

## Proteção e execução

1. Conferência somente leitura da conta/destino, engine, colunas, índices, flags, IDs e sete triggers existentes. Nenhuma tabela nova ou marcador desta migração existia.
2. Snapshot `faith-hub-pre-events-20261216-001`, concluído antes da alteração do esquema principal, com vínculo físico à instância verificado. Backup automático com retenção de sete dias preservado. Não houve solicitação de reinício.
3. Prova em schema descartável na mesma instância, com DDLs vazios e triggers reais clonados, dados sintéticos, no máximo quatro conexões e gateway em memória. Dez cenários passaram. O schema temporário foi removido.
4. Migração original executada no esquema principal. Adições de colunas exigem `ALGORITHM=INSTANT`; não há fallback para cópia da tabela. Esperas de locks limitadas a cinco segundos. O índice de reparo usa `INPLACE/LOCK=NONE` quando necessário.
5. Conferência dos DDLs das doze tabelas contra a prova isolada, campos legados preservados, tipos/defaults dos novos campos, marcador/checksum, auditoria, flags e hashes dos registros anteriores.
6. Segunda execução retornou `ALREADY_APPLIED`, sem duplicar a auditoria ou alterar os registros anteriores.

## Resultado no banco principal

| Item | Resultado |
| --- | --- |
| Tabelas novas | 12: compradores, caravanas/convites, pedidos/itens, recebedores/retornos, páginas/versões, política e liquidações. |
| Colunas novas | 9 em `events` e 5 em `event_lots`. As datas já existentes foram preservadas. |
| Flags novas | 8 registros globais, ambiente `all`, todos com `is_enabled=0`. |
| Eventos existentes | 7 registros, hashes dos campos anteriores iguais. |
| Lotes existentes | 8 registros, hashes dos campos anteriores iguais. |
| Ingressos existentes | 79 registros, hashes dos campos anteriores iguais. |
| Triggers | Sete definições anteriores preservadas. |
| Auditoria | Um registro de sucesso da migração. |
| Marcador | `20261215_001_event_commerce`, checksum conferido. |

## Prova SQL

A prova cobriu a migração duas vezes; preservação dos campos legados; disputa por capacidade entre grupos; isolamento de organização; adesão individual, consentimento, revogação e recuperação; confirmação duplicada de Pix simulado; snapshot percentual; transferência com novas vendas desligadas; estorno/liberação uma vez; e rejeição pelo trigger de conflito entre organização do lote e evento. A flag de capacidade foi ativada somente na organização sintética para exercitar o preenchimento real de `capacity_revision_id`.

Os caminhos exercitados de domínio, liquidação e auditoria usaram conexões temporárias injetadas e foram revisados. O driver é um artefato operacional dedicado; reutilização exige revisão das dependências e dos acessos padrão ao banco. Ele não altera a guarda do teste de container local.

Gates do código após o endurecimento da migração: TypeScript backend, **424/424 testes backend**, build Studio e build PWA com **53/53 testes** aprovados.

## Recuperação e pendências

A contenção inicial mantém as novas flags falsas e preserva o esquema aditivo. Não há `DROP` automático de estruturas ou reversão transacional do DDL. Uma recuperação por snapshot/PITR deve ocorrer em nova instância para reconciliação direcionada; não sobrescrever o banco inteiro para desfazer esta mudança.

MySQL e Asaas são gates separados. Permanecem pendentes configuração/homologação do recebimento central, percentual efetivo, procedimento de repasse, resolução operacional de timeout sem QR conhecido, conciliação/agenda/alarmes e publicação dos componentes compatíveis. A capacidade de rastrear cliente, igreja e pedido está detalhada na [análise Asaas](ASAAS_EVENTOS_RASTREABILIDADE_E_REPASSE_2026-12-16.md).

Antes de ativar transferências em volume, revisar a leitura dos relatórios de capacidade: substituição de credencial gera ingresso antigo cancelado e novo ingresso ativo; não confundir esse cancelamento técnico com desistência financeira do participante.

Resultados e hashes dos artefatos privados: [VALIDACAO_MYSQL_EVENTOS_2026-12-16.json](VALIDACAO_MYSQL_EVENTOS_2026-12-16.json). Este documento atualiza a pendência MySQL dos relatórios locais anteriores; a aprovação de banco não representa publicação dos aplicativos ou ativação das vendas.
