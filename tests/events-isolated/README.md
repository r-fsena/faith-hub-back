# Homologação SQL isolada de Eventos

Este conjunto usa MySQL descartável em `127.0.0.1:53316`, dados sintéticos e um gateway em memória. Não lê `.env`, `DB_HOST`, credenciais AWS ou configurações dos stages legados `dev/prod`.

Requer um daemon Docker local disponível. Esta preparação não inicia Docker nem cria recursos automaticamente.

Na raiz do backend:

```bash
docker compose -f tests/events-isolated/compose.yml up -d --wait
node scripts/test-event-commerce-mysql.cjs --local-container
docker compose -f tests/events-isolated/compose.yml down
```

O usuário/senha públicos do Compose servem somente para este container sem dados reais. O teste exige um marcador específico do init SQL antes de qualquer escrita, cria um banco `fh_events_isolated_<aleatório>` e remove somente esse banco ao finalizar. O datadir do container é `tmpfs`; encerrar o container descarta seus dados.

Sem `--local-container`, o script mostra o plano e não abre conexão alguma. Não configurar túnel para RDS, reutilizar banco real, trocar host/porta/credenciais ou adicionar fallback para credenciais do projeto.

Os cenários exercitam os serviços de domínio reais sobre SQL: disputa entre grupos pela capacidade, isolamento entre organizações, adesões individuais concorrentes, consentimento e projeção do coordenador, revogação/idempotência/histórico, confirmação duplicada, snapshot do percentual e estorno com enum legado `CANCELED`. O gateway é simulado; isso não homologa Asaas, IAM, filas ou o schema/triggers de produção.
