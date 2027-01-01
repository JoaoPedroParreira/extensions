# Video Studio · Chrome Companion

Extensão Manifest V3 e ponte Python locais, com integração opcional no Automático. O modo API Google continua disponível. A extensão está numa pasta própria e não lê os tokens nem cookies da conta.

## Estado desta versão

Versão **0.9.0**. Implementados: abertura automática do Studio, reconhecimento do canal, **Criar → Carregar vídeos → selecionar merge → título/descrição → não criado para crianças → Seguinte → Visibilidade → Guardar/Publicar**. Espera pela resposta do Studio às opções guardadas e fecha só o aviso final. Acompanha depois o vídeo pelo ID na tabela Conteúdo, mantendo o separador aberto.

As páginas automáticas ficam no grupo azul **Video Studio · YouTube**, com dois separadores preparados assim que o canal é reconhecido: envio e Conteúdo/inspeção. A inspeção exclui sempre o separador do formulário. A app pede a abertura do grupo através da ponte local e a extensão cria os separadores em segundo plano. Não reutiliza nem agrupa páginas pessoais soltas e não ativa uma aba a cada lote. Reutiliza o grupo depois de o worker reiniciar e respeita o estado recolhido escolhido pela pessoa. **Abrir Chrome / Studio** mostra o grupo por pedido explícito. Se o Chrome estiver fechado, a app inicia o navegador; a extensão prepara o grupo quando ligar.

O grupo de inspeção usa outra página Conteúdo quando necessário, mantendo o diálogo/envio original. Um redirecionamento para login ou uma página fora do Studio no grupo interrompe a navegação automática com explicação, em vez de abrir abas repetidamente. Conclui o login manualmente no Chrome. A nova permissão [`tabGroups`](https://developer.chrome.com/docs/extensions/reference/api/tabGroups) permite dar nome e cor ao grupo; a origem autorizada para o conteúdo continua limitada ao Studio.

A seleção usa o seletor de ficheiro realmente aberto pelo botão e confirma nome/tamanho antes de preencher os metadados. A proteção de energia mantém o sistema acordado durante trabalho ativo, permitindo apagar o ecrã. Uma suspensão forçada interrompe a execução; no regresso, recupera apenas o mesmo ficheiro/ID quando existem provas suficientes. Uma tentativa antiga sem ID nem confirmação exige a ação explícita **Repetir seleção**, após rever o canal.

**Experimental:** o adaptador do Studio foi testado em páginas locais simuladas num Chrome descartável. Ainda falta validar seletores e protocolo de entrega no Studio real, num perfil separado e com um vídeo de teste escolhido pelo utilizador. Não se deve considerar esta versão um substituto já validado da API para arquivos importantes. Uma interface alterada ou uma resposta não reconhecida deixa o lote em revisão e conserva o merge.

Existem três formas de reconhecer a entrega: resposta final da sessão de rede; passagem observada do mesmo ID de carregamento para processamento; ou vídeo já disponível na linha do mesmo ID, mesmo depois de reiniciar. As duas provas de interface permitem avançar o lote seguinte, mas não inventam bytes recebidos nem autorizam limpeza. **A carregar 100% com Cancelar continua em finalização.** O tempo restante é uma estimativa do Studio para o envio, não para toda a operação.

Na versão 0.8.0, um vídeo já disponível exige seleção e opções guardadas no diário, mesmo ID/canal, etiqueta **Carregado/Publicado na coluna Data**, duração compatível (até 2 segundos de arredondamento), privacidade correta, ausência de Cancelar e duas leituras estáveis separadas por pelo menos um segundo. Texto de descrição, título repetido e desaparecimento isolado de Cancelar não servem de prova. O estado desconhecido passa a «acompanhamento por recuperar»; não atualiza a hora dos 79% antigos. O histórico distingue **Disponível no Studio · validação integral pendente** de verificação integral para limpeza. Ver [diagnóstico e validação desta correção](../UPDATE_DISPONIBILIDADE_2026-10-29.md).

O detetor de rede usa cabeçalhos `x-goog-upload-*`, que não são um contrato público estável. A limpeza continua a exigir confirmação integral. Quando falta recibo final de rede, uma ligação API já disponível ao mesmo canal pode confirmar processamento/tamanho/privacidade. Sem essa prova, o merge é conservado, mesmo que a fila de envios já tenha avançado. A extensão nunca apaga vídeos.

## Selecionar clips já unidos e enviados (0.9.0)

Na Galeria, **Selecionar unidos e enviados** consulta os IDs do histórico no Studio. Substitui a seleção por originais dos merges cuja linha tem Carregado/Publicado, duração e privacidade corretas, em duas leituras estáveis. Abrange todas as páginas da galeria e respeita o filtro atual. A extensão atualiza/pagina só a inspeção protegida; uploads ativos têm prioridade. Chrome é aberto se estiver fechado, sem iniciar novos envios por esta consulta.

A consulta não depende da existência do merge local e não exige ligar a API Google. Os resultados ficam no SQLite da ponte (`presence_checks` e eventos) e no histórico, com hora/ID e indicação de presença. Pendentes, ambiguidades, falta de metadados, login/ligação indisponível e IDs não encontrados ficam por confirmar. Não encontrar uma linha não prova que o vídeo tenha sido apagado. Uma consulta sem resposta expira após três minutos.

As assinaturas dos originais são conferidas antes e no fim. Nos registos antigos sem assinatura, a seleção exige caminho exato do manifesto, duração da galeria compatível e datas do ficheiro anteriores ao merge/envio conhecido. Esta validação antiga não escreve assinaturas históricas nem autoriza limpeza automática. Sem esses dados, o clip não é selecionado. Alterar filtro/pasta/seleção durante a consulta conserva a escolha feita pela pessoa.

Esta opção apenas verifica e seleciona; não reenvia nem apaga vídeos. Presença no Studio e validação integral do ficheiro para limpeza são provas independentes. Ver [relatório desta atualização](../UPDATE_SELECAO_ENVIADOS_2026-10-29.md).

## Recuperação e limpeza opcional de originais (0.7.0)

Depois de Guardar, `target_closed`, lista vazia/desatualizada ou F5 são tratados como perda de acompanhamento, conservando o ID e a fase do envio. A inspeção tem token/papel próprios, recuperados no mesmo navegador; só essa página, ainda segura, pode ser atualizada. Uma edição manual ou outro upload nessa página retira essa autorização. O separador que pode estar a transferir nunca é atualizado automaticamente. As leituras desaceleram quando o estado continua indisponível; percentagem antiga é identificada como última leitura e a estimativa é retirada.

Parar prevalece sobre timers/callbacks antigos. Revisões de controlo e gerações de observação impedem que um erro atrasado substitua a recuperação. A app corrige o texto após leitura nova sem reativar o controlador que ficou parado. As escolhas feitas manualmente no formulário são conservadas para revisão.

No Automático existe **Apagar os clips originais após confirmação integral no YouTube**. Começa desligada; ativá-la autoriza somente os lotes novos criados depois dessa escolha. Desligar revoga todos os pendentes e voltar a ligar não os reautoriza. A preferência é independente da limpeza dos merges. A app exige prova recente do mesmo ID/tamanho/privacidade/processamento, manifesto e identidades intactas, sem reservas concorrentes. Originais primeiro e merge por último; uma limpeza parcial/bloqueada conserva o merge. O diário por ficheiro permite reconciliar um crash sem apagar substitutos com o mesmo nome. O histórico mostra contagens/GB e Refazer explica fontes eliminadas. Nenhuma limpeza de originais foi aplicada retroativamente aos lotes pessoais existentes.

Após um update, termina primeiro qualquer transferência em curso no Chrome. Reinicia a app e recarrega uma vez a extensão já instalada em `chrome://extensions`. App/host/extensão desta atualização usam 0.9.0; uma extensão antiga pode consultar a ponte mas não iniciar novas ações incompatíveis. O carregamento do próprio Chrome não é cancelado pela recusa. Não é necessário reinstalar nem conceder permissões novas.

Ver [relatório da atualização](UPDATE_RECUPERACAO_ROBUSTA_2026-10-29.md) e [plano de cenários](PLANO_RECUPERACAO_ROBUSTA.md). O ensaio real de regressão deve usar um vídeo pequeno escolhido para teste; os testes locais não provam disponibilidade nem rapidez do processamento do YouTube.

## Instalação inicial no Windows

1. Ao abrir a app, esta prepara e regista só o host `pt.videostudio.chrome_bridge_lab` no utilizador atual. **Preparar extensão** permite repetir a preparação e abrir a pasta.
2. No Chrome, abre `chrome://extensions`, ativa **Modo de programador**, escolhe **Carregar sem compactação** e seleciona a pasta `chrome_studio_extension/extension`.
3. Fixa o ícone Video Studio e abre o painel. A ligação local deve aparecer como ligada. O ID esperado é `ghljjkigpoflkmdnkembmpbfdhcpcgpd`.
4. Mantém a sessão iniciada no perfil Chrome onde instalaste a extensão. A app pede o grupo Studio em segundo plano e recebe automaticamente o nome/ID do canal. Para o mostrar, usa **Abrir Chrome / Studio** ou clica no grupo. Se surgir login, conclui-o no navegador.
5. No Automático, escolhe **Chrome / Studio (experimental)**, confere o canal reconhecido, os limites e a privacidade e clica em **Iniciar automático**. A extensão abre o Studio quando necessário e percorre o formulário. Não é preciso clicar em Ligar, Confirmar canal, Criar ou Seguinte por lote.

Depois da instalação, a ligação usa Native Messaging e reconecta automaticamente. Por defeito, a app prepara o grupo ao arrancar, sem trocar o separador atual de um Chrome já aberto; não inicia lotes sem clicar em Iniciar. Um destino escolhido manualmente nunca é substituído pelo canal observado. Um carregamento manual já aberto é respeitado: a extensão aguarda, sem o adotar nem repetir.

As permissões incluem `debugger`, necessária para selecionar o ficheiro local e observar as respostas da tarefa. O código só liga essa observação ao separador Studio escolhido, após reservar o lote, e desliga-a depois do recibo. O Chrome pode mostrar o aviso desta permissão. Não há depuração remota do perfil, extração de cookies nem transferência do conteúdo do vídeo através do Python.

Em 29/10 foi registada e testada a ponte nas duas vistas do registo do Windows; o lançador respondeu ao protocolo local na versão 0.2.0. Não se alterou o upload manual aberto no Chrome nem se fez um upload real para testar esta versão.

**Para atualizar:** quando o upload atual terminar, abre `chrome://extensions` e recarrega uma vez esta extensão; aceita a permissão de grupos se o Chrome a pedir e reabre a app. O Chrome precisa deste recarregamento para carregar o código novo de uma extensão sem compactação. Não recarregues durante um envio. Não foi aplicada esta atualização no perfil pessoal através de automação de interface.

## Recuperação e relatórios

- Uma tarefa iniciada nunca regressa automaticamente a «Na fila». Após perda de ligação, a observação pode ser retomada se existir um único vídeo do mesmo ID/canal, com envio e opções já registados. Não seleciona novamente o ficheiro, não clica Guardar outra vez e respeita Parar.
- Parar na app retira a autorização de tarefas ainda em espera. Se o Chrome já começou a transferir o ficheiro, esse carregamento pode continuar no navegador; a extensão pára o controlo e conserva o merge para revisão, sem cancelar cegamente um upload remoto.
- A fila de eventos da extensão conserva o mesmo ID até receber ACK do SQLite, evitando duplicação de eventos após reinício.
- Recusas definitivas ficam no relatório e numa fila local de eventos recusados; não são repetidas indefinidamente nem deixam avançar a operação recusada. Falhas de rede/escrita conservam o evento pendente até nova confirmação.
- Uma entrega confirmada por rede ou transição UI permite preparar o lote seguinte. O merge anterior fica guardado até à verificação integral. Guardar/Publicar só acontece quando essa tarefa o autorizou e a resposta às opções é gravada antes de fechar o aviso.
- O painel permite abrir o vídeo pelo ID, exportar o relatório e verificar uma página já aberta. Falta de prova não é tratada como ausência do vídeo.
- O protótipo da extensão nunca apaga ficheiros. A app mantém a limpeza de saídas próprias com confirmação integral e recente, assinatura inalterada e originais disponíveis.
- Dados da ponte: `chrome_studio_extension/data/studio_bridge.sqlite3`; relatórios por tarefa: `data/reports/`. O código não guarda cabeçalhos completos, tokens, cookies ou URLs privadas das sessões nos relatórios.
- Relatórios gerais da app: pasta `reports`, botão **Atividade → Exportar relatório**. Exporta texto, JSON e JSON por lote, conservando o SQLite original.
- Na app, **Histórico de merges** conserva clips pela ordem original, opções disponíveis, IDs e estados. **Verificar estado** só consulta quando já existe ligação API; sem essa ligação abre o vídeo no Studio. **Refazer este merge** cria outra saída dos mesmos originais, sem reenviar/apagar o anterior. Registos antigos sem opções identificam o uso do perfil atual.

## Testes locais

Sem dependências Python novas:

```powershell
python -m unittest discover -q
python -m unittest chrome_studio_extension.tests.test_bridge -q
node --test chrome_studio_extension/tests/core.test.js chrome_studio_extension/tests/native-client.test.js
node --test chrome_studio_extension/tests/flow.test.js chrome_studio_extension/tests/dom.test.js
node --test chrome_studio_extension/tests/progress.test.js chrome_studio_extension/tests/worker.test.js
```

`npm test` na pasta `chrome_studio_extension` executa os testes JavaScript. As suites de navegador usam um perfil descartável e substituem as páginas por HTML local. Usam o módulo Playwright instalado no ambiente ou o do runtime de desenvolvimento. Podes indicar o módulo com `VS_PLAYWRIGHT_PATH` e um executável do Chrome com `VS_CHROME_PATH`. As capturas ficam em `tests/artifacts/`.

A CLI permite ensaiar a fila sem abrir Chrome: `python chrome_studio_extension/bridge/cli.py --help`. Por defeito, tarefas CLI não começam nem publicam automaticamente. O instalador `python chrome_studio_extension/bridge/install_host.py` só gera ficheiros; `--register` é explícito e `--unregister` remove apenas a chave própria, conservando dados e vídeos.

## Referências e limites

- [Native Messaging](https://developer.chrome.com/docs/extensions/develop/concepts/native-messaging), [permissão debugger](https://developer.chrome.com/docs/extensions/reference/api/debugger), [ciclo do service worker](https://developer.chrome.com/docs/extensions/develop/concepts/service-workers/lifecycle).
- [YouTube: máximo de 12 horas ou 256 GB, o menor](https://support.google.com/youtube/answer/71673?hl=pt). «Sem limite de GB» retira só o limite do utilizador. Os campos legados GB da app usam 1024³ bytes; a proteção do serviço usa conservadoramente 256 mil milhões de bytes.
- [Termos do YouTube](https://www.youtube.com/static?template=terms) e [revisão da Chrome Web Store](https://developer.chrome.com/docs/webstore/review-process). Um fluxo visível não garante ausência de erros nem dispensa permissões/termos aplicáveis; distribuição e utilização precisam de validação própria.
