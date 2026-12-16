# Simulação local de Eventos

**Data:** 16/12/2026. Prévia interativa com dados fictícios em memória. Nenhum banco, Cognito, gateway, tenant real ou ambiente de produção é utilizado.

## Abrir

- Central da simulação: http://127.0.0.1:5203
- Studio: http://127.0.0.1:5204
- Página pública: http://127.0.0.1:5206/e/igreja-preview/encontro-preview
- Política Master: http://127.0.0.1:5204/?view=policy&role=SUPERADMIN

Para iniciar novamente, na pasta `faith-hub-backend`:

```bash
node scripts/preview-events-local.mjs
```

O comando abre os três servidores somente em loopback. Se uma porta estiver ocupada, encerra a inicialização sem matar processos existentes. `Ctrl+C` encerra a simulação. Não executar o backend habitual nem carregar `.env` para esta prévia.

## Jornada sugerida

1. Abra o Studio e selecione **Encontro de Comunidades**.
2. Revise **Ingressos e lotes**: 1º lote de R$ 50 e 2º lote de R$ 65, com validade e sequência. Os valores são fictícios.
3. Em **Página pública → Capa**, teste o carrossel com três imagens sintéticas iniciais. Adicione até oito imagens, edite as descrições e a ordem. Salve o rascunho e publique; atualize a LP. Use setas, indicadores, teclado ou gesto lateral no celular. Não há rotação automática nem vídeo na capa.
4. Na LP, compre individualmente ou escolha compra centralizada para caravana. O exemplo oferece 5% de desconto somente na compra centralizada; cada participante é identificado separadamente.
5. Após reservar, use **Confirmar último Pix simulado** na central ou no banner da LP. Atualize o pedido e veja os QRs individuais.
6. Solicite cancelamento por pessoa e acompanhe/aprove no Studio. Taxa e líquido refletem os estornos simulados.
7. Use o código `DEMO` de um ingresso confirmado na Portaria para registrar uma entrada fictícia.
8. Altere o percentual na configuração Master. Novos pedidos usam a nova taxa; os anteriores conservam o snapshot.
9. Use os controles da central para encerrar o 1º lote, despublicar a LP ou reiniciar os exemplos.

## Caravana com pagamento individual

1. Na aba **Organizar caravana**, crie o grupo na modalidade em que cada pessoa paga seu ingresso. O acompanhamento fica em **Minhas compras → Minhas caravanas**.
2. Gere e copie o convite. O link possui validade e pode ser revogado no painel do responsável.
3. Abra o link em outro perfil de navegador e entre/cadastre-se com um e-mail fictício diferente. A verificação usa `123456`, sem envio de mensagem. Também é possível sair e entrar com outro e-mail na mesma janela.
4. O integrante faz uma compra de um ingresso para si, pelo preço vigente do lote. O desconto da compra centralizada não se aplica. O consentimento para exibir seu nome ao coordenador vem desmarcado.
5. Confirme o Pix sintético pela faixa da LP desta conta e consulte seu ingresso. O coordenador acompanha contagens e nomes autorizados; não acessa pedidos, valores, contatos ou QRs dos integrantes.
6. Revogue o convite e confira que novas adesões são recusadas, preservando as compras já feitas. No produto, o mesmo contrato está integrado ao PWA; esta central apresenta a LP e o Studio.

## Dados e limites

- O percentual Master inicial de 5% é demonstrativo; não configura uma taxa comercial real.
- A conta do comprador já inicia conectada. Login, logout, cadastro e recuperação são simulados. O código de verificação é `123456`; nenhum e-mail é enviado.
- Pix e QRs usam marcadores `SIMULACAO`/`DEMO`, sem valor financeiro ou validade de entrada real.
- Os controles API e os perfis definidos por parâmetro/token são exclusivos desta fixture. Não representam a implementação de autenticação/autorização do backend real.
- Uploads ficam em memória. Documentos guardam uma URL HTTPS fictícia; somente o render da prévia reescreve esse host para a mídia local. Validadores e arquivos do produto permanecem intactos.
- A prévia pública bloqueia conexões externas e iframes. Vídeos podem ser configurados no editor, mas a reprodução de YouTube/Vimeo não é liberada nesta simulação isolada.
- Reiniciar limpa eventos editados, pedidos e imagens e repõe os exemplos. Atualize as abas abertas após o reset.
- As duas modalidades de caravana estão presentes nesta simulação. Compartilhamento de convite/transferência é manual; não há comunicação automática ao destinatário.
- As oito flags novas ficam falsas no código real. Sua liberação nesta fixture existe apenas na memória da simulação.

## Arquivos de suporte

- `faith-hub-backend/scripts/preview-events-local.mjs`: central e API fictícia compartilhada.
- `faith-hub-web/scripts/preview-event-studio.mjs`: componentes reais do Studio com API/auth locais.
- `faith-hub-site/scripts/preview-event-public.mjs`: componentes reais da LP/compra com identidade simulada.

Os scripts não publicam recursos, não alteram flags reais e não substituem a homologação de MySQL/Asaas prevista no plano.
