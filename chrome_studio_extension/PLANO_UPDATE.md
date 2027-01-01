# Lista acordada para o próximo update

Lista original conservada e atualizada após autorização de 28/10 para implementar na app. A extensão continua numa pasta própria, sem ler tokens/cookies. Em 29/10 foi registada/testada a ponte local no Windows e implementado o fluxo das capturas. A compatibilidade com um upload real continua por validar.

## Regras dos lotes na app — implementadas e testadas localmente

- [x] Escolher mais antigos → recentes ou recentes → antigos, sempre por ordem, sem saltar clips para preencher lacunas.
- [x] Definir primeiro o maior prefixo consecutivo permitido pela duração e pelo máximo de GB do merge; verificar depois o espaço de trabalho desse lote completo.
- [x] Nunca ultrapassar 12 horas nem o limite real de tamanho configurado. Um lote pode ficar abaixo de 12h por atingir o máximo de GB.
- [x] Exemplo: clips de 6h e 7h originam dois lotes, de 6h e de 7h. Clips de 5h, 4h e 4h originam 9h e 4h.
- [x] Aceitar lote com um único clip, incluindo o último lote; não recomprimir só para preencher horas ou GB.
- [x] Se um clip isolado ultrapassar os limites, parar e explicar o bloqueio, sem o saltar nem cortar automaticamente.
- [x] Exemplo: merge de 4h estimado em 120 GB não avança com máximo de 110 GB.
- [x] Opção explícita «Sem limite de GB», que desliga apenas o limite escolhido pelo utilizador, mantendo tempo, limites do serviço e segurança do disco.
- [x] Se o lote planeado não couber no espaço livre, aguardar/parar em vez de o reduzir para aproveitar o resto do disco.
- [x] Reserva de segurança configurável, por exemplo 20 GB no disco do Windows, mais orçamento por volume de saída/temporários.
- [x] Revalidar antes da exportação e vigiar durante a mesma, incluindo consumo de outras aplicações; interromper exportação em segurança se necessário. Uploads de saídas já concluídas podem continuar.
- [x] Manter escolha de overlay, privacidade público/não listado/privado, limpeza manual/automática e verificação contínua.
- [x] Comportamento atual: conservar originais e só limpar o merge próprio depois da confirmação forte e documentada; saídas pendentes continuam guardadas. A opção de apagar originais é independente, desligada por defeito e só vale para novos lotes autorizados.

## Recuperação, desempenho e diagnóstico

- [x] Rever a recuperação antiga do lote `caf6f0c2`: encontrar ID e tamanho nos metadados não substitui uma resposta final de entrega. Não afirmar 100% sem prova.
- [x] Separar envio incompleto, entrega recebida, processamento pendente, pronto e limpeza concluída.
- [x] Consultar a sessão/estado antes de repetir; conservar sessão, bytes confirmados, ID e histórico após bloqueios. Sessões expiradas ou resultados ambíguos exigem revisão.
- [x] Continuar os próximos lotes após entrega realmente confirmada, mantendo cópias até processamento/verificação concluídos.
- [x] Medições Mbps/MB/s e estimativas reais de fase preservadas; sem promessas de percentagem.
- [ ] Comparar o débito real da API e do Studio no mesmo vídeo/rede, após validar o modo experimental.
- [x] Investigar o bloqueio completo do Windows sem atribuir causa não demonstrada à app. Preservar horário, recursos e erros relevantes.

## Modo Chrome / YouTube Studio — este projeto

- [x] Extensão Manifest V3 separada, com painel e operações visíveis.
- [x] Ligação local automática ao abrir a app após instalação/autorização inicial; a extensão deve já estar ativa no perfil escolhido.
- [x] Abrir/encontrar Studio visível, identificar o canal e confirmar correspondência com a tarefa.
- [x] A app envia só caminho, assinatura/identificador, canal e opções; o Chrome transfere o ficheiro diretamente. Não passar GB em mensagens nem ler cookies/tokens.
- [x] Preencher título, descrição, privacidade e audiência previstas na tarefa.
- [x] Percorrer Criar → Carregar vídeos → selecionar ficheiro → Detalhes → Elementos → Verificações → Visibilidade → Guardar, com os rótulos portugueses das capturas.
- [x] Guardar opções enquanto o Chrome transfere; separar esta ação da confirmação de entrega.
- [x] Confirmar a resposta do Studio às opções antes de fechar apenas o popup; manter o separador aberto.
- [x] Seguir a linha pelo ID depois do popup fechar; não misturar títulos/percentagens de vídeos diferentes.
- [x] Tratar 100% com Cancelar como finalização e reconhecer processamento em fila/demorado.
- [x] Libertar o fluxo após duas leituras estáveis da transição do mesmo ID, sem autorizar limpeza só com esta prova.
- [x] Apresentar o tempo restante estimado pelo Studio apenas na fase de envio.
- [x] Retomar só a observação do ID após reconexão, sem nova seleção/envio e respeitando Parar.
- [x] Corrigir a ponte desligada: Python com stdio e chave própria nas vistas 32/64 bits do Windows.
- [x] Reconhecer e transmitir o canal à app sem exigir Confirmar canal por lote.
- [x] Esperar por uploads manuais e não navegar sobre separadores do utilizador que pertençam a outro canal.
- [x] Conferir histórico local e candidatos no Studio. Título ou percentagem isolados nunca provam entrega; ambiguidades ficam em revisão.
- [x] Guardar recibo final, ID e observações de processamento sem confundir estados.
- [x] Não repetir upload automaticamente após perda de ligação ou reinício do navegador.
- [x] Começar por testes locais e perfil descartável; conservar o upload aberto no Chrome habitual durante este desenvolvimento.
- [ ] Adaptar e testar o fluxo real da interface do Studio num perfil separado antes de integrar/publicar. Interface visível não garante ausência de erros nem dispensa os termos/permissões aplicáveis.

## Relatórios e rastreabilidade — este projeto

- [x] Relatórios locais, consultáveis na app, por data e ID de lote; exportação legível e JSON.
- [x] Registar app/extensão, versão, canal, fontes/ordem/assinaturas, opções, limites, espaço antes/depois e motivo exato de terminar cada lote.
- [x] Registar fases, tempos, avisos, erros, tentativas, decisões, recibos, ID/link, verificações e prova que autorize uma limpeza futura.
- [x] Gravar eventos críticos antes de avançar; conservar fila local de eventos da extensão quando a ponte não responde.
- [x] Deduplicar eventos na reconexão e não perder o estado por suspensão do service worker.
- [x] Registos compactos, com progresso agregado e gestão de tamanho; não guardar passwords, cookies, tokens ou URLs privadas de upload.
- [x] Se não conseguir guardar o rasto crítico, não iniciar mais operações. Nunca apagar vídeos a partir da extensão.
- [x] Aba Histórico de merges com importação de registos antigos, pesquisa, paginação, fontes ordenadas, opções, ID e último estado conhecido.
- [x] Abrir vídeo/consultar estado sem reenviar nem autorizar limpeza a partir de um título/ID isolado.
- [x] Refazer o merge escolhido com os mesmos originais/ordem e saída nova, conservando o envio anterior.
- [x] Identificar registos antigos sem opções guardadas que usarão o perfil atual.

As caixas assinaladas significam código implementado/testado localmente; não provam compatibilidade real do Studio. A ponte local foi efetivamente registada/testada nesta máquina. A causa do bloqueio completo do Windows permanece por determinar. Ver README e UPDATE_STUDIO_2026-10-29.md para utilização e validação.


## Ocorrência de 29/10 — recuperação implementada na versão 0.7.0

Plano de implementação e testes: [PLANO_RECUPERACAO_ROBUSTA.md](PLANO_RECUPERACAO_ROBUSTA.md). Implementação autorizada posteriormente; ver UPDATE_RECUPERACAO_ROBUSTA_2026-10-29.md para provas e limites da validação.

Registo solicitado sem alterar código durante o envio. Evidência: `reports/incidents/20261029-142341-studio-lista-observacao/ocorrencia.md`.

- [x] Esperar pela linha do ID correto e gerir tabela Conteúdo desatualizada, sem confundir ausência momentânea com falha de upload.
- [x] Atualizar apenas a aba de inspeção quando necessário, preservando a que transfere o ficheiro.
- [x] Recuperar observação após navegação/detach do mesmo ID; não selecionar o ficheiro novamente.
- [x] Retirar o erro antigo da app quando a ponte retoma e voltar a apresentar progresso atual.
- [x] Guardar aba/horário da navegação, detach e recuperação para distinguir a causa de um simples F5.

## Opção de apagar originais após confirmação — implementada e testada localmente

Pedido de 29/10: acrescentar **☐ Apagar os clips originais após confirmação integral no YouTube**, independente da limpeza dos unidos e desligada por defeito. Regras completas na secção 8.1 de [PLANO_RECUPERACAO_ROBUSTA.md](PLANO_RECUPERACAO_ROBUSTA.md).

- [x] Guardar autorização explícita por lote; não aplicar retroativamente a lotes antigos ou pendentes sem essa autorização.
- [x] Só apagar após confirmação forte do vídeo integral e processado, com manifesto completo e identidade/assinatura dos clips inalterada.
- [x] Respeitar fontes reservadas por outras tarefas, revogação da opção e Parar; eliminar apenas os clips exatos do lote.
- [x] Conservar o merge durante a limpeza dos originais; se ambas as limpezas estiverem ativas, apagar o merge por último.
- [x] Guardar resultado por ficheiro e reconciliar falhas/reinícios sem atingir ficheiros substitutos.
- [x] Mostrar contagem/espaço libertado e explicar quando Refazer merge deixa de ser possível.

## Selecionar já unidos e enviados — implementado localmente em 0.9.0

- [x] Botão na galeria, em todas as páginas do filtro atual, com progresso e resumo.
- [x] Consulta automática da extensão pelo ID/canal, duração e privacidade, incluindo paginação protegida e duas leituras estáveis.
- [x] Pedidos/relatórios separados dos uploads; sem reenvio, alteração das limpezas ou exigência de API Google.
- [x] Originais alterados, registos incompletos, processamento pendente e mudanças manuais da seleção ficam protegidos.
- [x] Validação dos registos antigos por duração/datas sem fabricar assinatura histórica ou autorização de limpeza.
- [x] Testes locais do botão, worker, ponte, reinício, paginação, upload ativo e expiração.
- [ ] Ativação da extensão e ensaio no Studio real. Ver `UPDATE_SELECAO_ENVIADOS_2026-10-29.md` e `gallery-delivery-validation.json`.
