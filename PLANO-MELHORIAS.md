# Plano de melhoria das cinco extensões

Base analisada — commit `9aba604`. Análise estática e resultados dos testes anteriores à elaboração deste plano. Os cenários propostos abaixo servem para confirmar os riscos antes de alterar o comportamento. Os valores de desempenho são metas iniciais, ainda por medir.

## Como entregar uma tarefa à IA

Envia a instrução seguinte com **um único identificador** e a secção correspondente. Começa por D1. Cada pasta indicada é a base dos caminhos da respetiva secção.

> Executa apenas a tarefa indicada. Lê os ficheiros apontados e os testes existentes. Reproduz o problema com dados fictícios e regista o resultado inicial. Se o comportamento já estiver correto, mostra a evidência e evita uma alteração desnecessária. Faz a menor alteração que resolve o caso, conserva as preferências existentes e testa também o caminho inverso. Usa um perfil temporário para testes de navegador. No fim, indica os ficheiros alterados, os testes executados, o resultado e o que ficou por verificar. Para antes da próxima tarefa.

Um teste que falha por falta de dependências ou pela pasta de execução conta como bloqueado. Corre os testes na pasta de cada extensão, salvo indicação em contrário. Nos testes de navegador, usa o Playwright disponível no ambiente de desenvolvimento. Mantém os testes independentes das contas e dos dados reais.

## 1. Dark Mode Enforcer · 1.4.0

Pasta `dark-mode-enforcer/`. A extensão já tem seis paletas, exceções por domínio e tratamento próprio para Docs e Sheets. A prioridade é tornar o resultado previsível ao abrir uma página, mudar de tema, navegar e desligar a extensão. Trabalha pela ordem D1 a D8.

### D1 · Texto legível em páginas com fundo transparente

**Onde** — `adaptive.js`, função `inspect`, `settings.js`, função `readable`, e `styles.css`.

O CSS escurece a raiz, mas a correção de texto exige um antepassado marcado com `data-dme-adaptive-bg`. Se o corpo e os blocos forem transparentes, o texto preto pode ficar sobre a raiz escura sem receber correção.

1. Criar uma página com raiz e corpo transparentes, parágrafo preto, ligação azul, texto cinzento semitransparente e uma caixa branca. Guardar a aparência inicial.
2. Considerar o fundo da raiz convertida ao calcular o fundo efetivo. Compor transparências até encontrar uma camada opaca. Avaliar o contraste da cor visível, incluindo o alfa do texto. Preservar cores que já são legíveis.
3. Tratar imagens e gradientes com cautela. Uma caixa opaca sobre uma fotografia deve ser avaliada pela cor da caixa.

**Aceite quando** o texto normal dos exemplos sobre fundos sólidos atingir 4,5:1, as ligações continuarem distinguíveis e desligar repuser as cores originais. Medir pelas cores finais no navegador. Acrescentar casos a `tests/contrast-stability-browser.cjs`.

### D2 · Acompanhar o tema do site durante a navegação

**Onde** — `content.js`, funções `originalBrightness`, `apply` e `observeBody`. Teste em `tests/native-theme-browser.cjs`.

A decisão usa cinco pontos da janela, mas a observação de mudanças de tema está concentrada em `html` e `body`. Uma aplicação pode trocar só o contentor principal. Além disso, um fundo escuro na raiz termina a medição antes de avaliar um painel claro que ocupa o ecrã.

1. Simular uma aplicação que alterna claro → escuro → claro sem recarregar e depois substitui o contentor. Repetir com raiz escura e conteúdo claro a ocupar quase toda a janela.
2. Voltar a medir quando o contentor dominante mudar de classe, tema ou identidade. Agrupar eventos e ignorar alterações produzidas pela extensão. Evitar que um menu ou diálogo temporário decida o tema da página inteira.
3. Manter a precedência do interruptor global, da exclusão do site e do modo forçado sobre a deteção automática.

**Aceite quando** o automático acompanhar as três transições, o tema escuro nativo recuperar as suas cores e abrir ou fechar um diálogo não provocar alternância. Confirmar também o estado devolvido por `getStatus`.

### D3 · Formulários, menus e estados de interação

**Onde** — `adaptive.js` e `styles.css`. Aproveitar `tests/adaptive-browser.cjs`.

A inspeção cobre uma lista fixa de elementos. Há remoção da marca de borda sem uma regra equivalente que a aplique. Estados como foco, texto auxiliar e seleção precisam de verificação visual própria.

1. Montar um formulário com campo vazio, campo preenchido, erro, botão desativado, seleção, tabela e menu flutuante. Testar com rato e teclado.
2. Corrigir apenas os estados que perderem legibilidade. Preservar o significado das cores de erro, sucesso e aviso. Garantir foco visível e um limite distinguível nos campos.
3. Abrir o menu, percorrer com Tab, escrever, selecionar texto e fechar com Escape. Comparar posição e dimensões antes e depois.

**Aceite quando** texto e controlos forem identificáveis nos seis temas, o foco se mantiver visível e o menu abrir no mesmo local. Guardar capturas comparáveis para o tema neutro e para o preto.

### D4 · Evitar trabalho repetido em páginas longas

**Onde** — `adaptive.js`, funções `queue`, `flush` e `batch`, e `styles.css`.

Os lotes processam 80 elementos, mas a seleção de todos os descendentes acontece antes do primeiro lote. Novas alterações podem iniciar ciclos sobrepostos. Cada cor inédita volta a escrever a folha de estilos acumulada.

1. Medir numa lista com 5 000 linhas e 20 atualizações consecutivas. Registar duração, número de elementos inspecionados, tarefas acima de 50 ms e número de regras geradas.
2. Usar uma única fila por documento, eliminar raízes redundantes e interromper trabalho desatualizado ao trocar de tema. Dividir também a descoberta dos elementos se a medição justificar.
3. Inserir regras de cor incrementalmente e retirar regras obsoletas de forma segura. Verificar se desativar transições em toda a página durante cada lote interrompe animações alheias.

**Aceite quando** a fila chegar a zero, mudar de tema durante o processamento deixar apenas o último tema e repetir a mesma lista dez vezes estabilizar o número de regras. Comparar três execuções no mesmo computador. Procurar eliminar tarefas da extensão acima de 50 ms.

### D5 · Reduzir o clarão inicial

**Onde** — `manifest.json`, `content.js` e `styles.css`. Fazer depois de D2.

O processamento genérico começa em `document_end`. Medir primeiro o carregamento lento e guardar uma sequência de imagens. Se houver clarão, experimentar uma preparação mínima no início do documento, com remoção garantida em caso de falha. Reservar a medição completa para quando o conteúdo existir.

**Aceite quando** a sequência mostrar menos fotogramas claros numa página clara convertida e nenhuma cobertura persistente em páginas excluídas, escuras nativas ou com leitura das preferências em erro. Repetir com a extensão desligada.

### D6 · Fazer o popup refletir a página real

**Onde** — `popup.js`, `popup.html`, `popup.css`, `settings.js` e `content.js`.

A pré-visualização usa filtros CSS e a página calcula cores com `DME.adjust`. O estado do Docs é apresentado mesmo quando o tratamento das páginas está desligado. A gravação das opções reconstrói o objeto e pode repor uma preferência antiga de multimédia.

1. Alinhar a amostra com a paleta efetiva. Mostrar fundo, texto, ligação e campo, com valores atuais dos três ajustes.
2. Distinguir estado global, decisão do site e tratamento específico do editor. Atualizar o estado após a aplicação efetiva. Em erro de gravação, repor os últimos valores guardados.
3. Alterar apenas a preferência editada. Explicar que os ajustes são globais e que a exceção por domínio de `docs.google.com` abrange ambos os editores.

**Aceite quando** o popup e a página coincidirem nos extremos dos ajustes, uma alteração rápida seguida de reabertura mostrar o último valor e uma preferência antiga sobreviver à mudança de brilho. Usar `tests/popup-browser.cjs` e `tests/extension.test.cjs`.

### D7 · Google Docs

**Onde** — `docs.js`, `docs-paint.js`, `styles.css` e `tests/docs-browser.cjs`.

O observador percorre todas as páginas mesmo com o tratamento desligado. O adaptador recebe a tonalidade, enquanto a pré-visualização apresenta também os ajustes globais.

1. Suspender a inspeção quando o tratamento estiver desligado e limpar as marcas próprias. Ao reativar, avaliar as páginas presentes e as que surgirem depois.
2. Testar duas páginas claras, uma escura, texto colorido e imagem. Aplicar os ajustes às superfícies suportadas ou indicar no popup quais se aplicam.

**Aceite quando** escrever e deslocar o documento preservar o cursor, as imagens e a formatação, desligar restaurar a página e alterações posteriores com o modo desligado deixarem de provocar varrimentos.

### D8 · Google Sheets

**Onde** — `content.js`, `sheets-ui.js`, `sheets-paint.js` e `styles.css`.

A observação inicial termina após 15 segundos ou quando encontra a grelha. Uma grelha substituída mais tarde pode perder a associação. Desligar o tratamento específico pode ainda deixar a conversão genérica ativa.

1. Reproduzir montagem tardia e substituição da grelha sem recarregar. Voltar a associar o tratamento à grelha atual, com observação limitada ao editor.
2. Verificar células claras, células coloridas, seleção, barra de fórmulas, imagens e diálogos. Definir o comportamento do interruptor da folha de acordo com a sua legenda.

**Aceite quando** a nova grelha for tratada uma única vez, os diálogos forem opacos, a seleção ficar visível e desligar o tratamento preservar a folha original. Usar `tests/sheets-browser.cjs` e `tests/sheets-ui-browser.cjs`.

**Validação final do Dark Mode** — executar `node --test tests/extension.test.cjs` e cada um dos sete ficheiros `tests/*-browser.cjs` individualmente com Node. Comparar os mesmos exemplos com a extensão desligada, automática, forçada e excluída. Incluir fotografia, vídeo, ícone colorido e gráfico. Verificar o resultado visível, além dos atributos internos. Registar falhas por página, modo e paleta.

## 2. AI Chat Exporter · 2.0.2

Pasta `ai-chat-exporter/`. Os 14 testes anteriores passaram, incluindo a exportação de um PDF com imagens. Começar pelos formatos que ainda descartam os dados cedo.

### A1 · Confirmar a gravação antes de limpar a exportação

Em `background.js`, `finish` marca Markdown, JSON e texto como concluídos assim que o Chrome aceita o pedido. Usar como referência a confirmação em `pdf_gen.js`. Associar o identificador do download à tarefa, mostrar o estado em `popup.js` e permitir repetir uma gravação interrompida com os dados já extraídos.

**Aceite quando** cancelar a janela de gravação, interromper a transferência e reiniciar o serviço durante a gravação produzirem estados recuperáveis. Só uma transferência concluída deve limpar os dados automaticamente.

### A2 · Impedir que dois eventos concluam a mesma conversa

Em `background.js`, simular a chegada simultânea do resultado, do alarme e do fecho do separador. A validação atual lê o estado antes de várias operações assíncronas. Serializar as mudanças por tarefa e voltar a validar o identificador antes de guardar. Testar também dois pedidos de início em simultâneo.

**Aceite quando** cada conversa produzir um resultado ou erro, o lote seguinte abrir uma vez e cancelar impedir que um resultado atrasado reative a tarefa. Preservar o separador original do utilizador.

### A3 · Tornar visíveis as perdas de imagens

Em `content.js`, `background.js` e `pdf_gen.js`, contabilizar imagens capturadas, indisponíveis e omitidas por tamanho. Mostrar o resumo antes de repetir. Verificar o consumo de armazenamento quando os dados passam para `pendingPdf`.

**Aceite quando** um lote com imagem válida, imagem expirada e imagem acima do limite gerar um PDF legível, com contagens corretas e sem duplicar mensagens. Testar também uma falha de armazenamento. Executar `node --test tests/*.test.cjs`.

## 3. Media Downloader & Screenshot · 2.1.0

Pasta `media-downloader-screenshot/`. Os nove testes anteriores passaram. Priorizar a correspondência entre a página atual, a seleção e o resultado do download.

### M1 · Atualizar resultados ao navegar dentro de um site

Em `background.js`, a lista é limpa no pedido do documento principal. Em `interceptor.js`, a coleção deixa de aceitar entradas ao chegar a 400. Testar duas páginas consecutivas sem recarregar e um feed com 401 recursos. Rever também as listas de `content.js`. Associar os resultados à navegação atual e substituir os mais antigos quando se atingir o limite.

**Aceite quando** o recurso 401 aparecer, os recursos da página anterior deixarem de surgir após a navegação e uma resposta atrasada da primeira página não contaminar a segunda.

### M2 · Explicar o alcance da seleção

Em `popup.js`, a seleção geral abrange os cartões apresentados, mas o botão de download inclui itens selecionados noutras vistas. Mostrar quantos estão ocultos e fornecer uma ação para limpar a seleção. Tornar explícito se a seleção inclui só os itens apresentados.

**Aceite quando** selecionar imagens, mudar para vídeos, filtrar e carregar mais de 60 resultados produzir uma contagem que corresponda exatamente aos pedidos de download. Preservar a seleção das falhas.

### M3 · Acompanhar o lote depois de fechar o popup

O ciclo de downloads reside em `popup.js`. Transferir a gestão do lote para `background.js`, persistir o progresso na sessão e distinguir pedidos iniciados, concluídos e interrompidos. Confirmar a captura antes de indicar que foi guardada.

**Aceite quando** fechar e reabrir o popup a meio de dez ficheiros recuperar o progresso, permitir repetir apenas as falhas e evitar duplicados. Executar `node --test tests/regression.test.cjs` e simular o fecho do popup num perfil temporário.

## 4. Light Adblock · 1.1.1

Pasta `light-adblock/`. O teste anterior passou. Priorizar a consistência entre preferências, regras efetivas e estado apresentado.

### L1 · Evitar sincronizações repetidas

Em `popup.js` e `options.js`, gravar preferências envia também `SYNC_RULES`. Em `background.js`, a alteração do armazenamento já agenda sincronização. A fila ordena o trabalho, mas pode repetir a mesma atualização. Reutilizar o resultado para configurações iguais e conservar a recuperação após erro.

**Aceite quando** uma mudança normal produzir uma única atualização efetiva, alterações rápidas terminarem na última configuração e uma alteração sincronizada de outro dispositivo continuar a funcionar.

### L2 · Recuperar de uma aplicação parcial

Em `background.js`, simular sucesso nas regras dinâmicas seguido de falha nas estáticas. Comparar o estado aplicado com o pretendido, apresentar a divergência e permitir repetir. Em `shared.js`, testar uma lista antiga com uma entrada inválida e apresentar qual precisa de correção.

**Aceite quando** a interface comunicar a falha sem indicar sucesso, as entradas válidas permanecerem disponíveis e a repetição convergir para a configuração guardada.

### L3 · Repor a página ao desligar

Em `content.js`, verificar a remoção da classe `tp-modal-open` e o ciclo de vida de `restoredArticle`. Preferir efeitos reversíveis. Testar a passagem entre dois artigos no mesmo separador e o regresso pelo histórico.

**Aceite quando** desativar ou adicionar uma exceção retirar os efeitos próprios, preservar os diálogos legítimos e evitar texto repetido ou deslocação bloqueada. Executar `node --test test.cjs` e testar páginas locais com diálogo e navegação simulada.

## 5. Video Studio · Chrome Companion · 0.11.34

Pasta `chrome_studio_extension/`. Executar os testes a partir da **raiz do repositório**, onde fica também `studio_power.py`. Usar bases temporárias e páginas simuladas. A aplicação principal é externa a este repositório.

### V1 · Fechar ligações SQLite no Windows

Na verificação anterior, sete dos 80 testes da ponte deram erro ao remover bases temporárias. Em `tests/test_bridge.py`, rever os usos diretos de `sqlite3.connect`. O contexto de transação por si só não garante o fecho. Em `bridge/store.py`, rever também as exceções durante a preparação da ligação, antes de chegar ao bloco final de fecho.

1. Reproduzir primeiro o caso de base corrompida e um caso de linha inválida. Identificar a ligação que ficou aberta.
2. Corrigir o fecho nos testes e, se confirmado, no caminho de erro da ponte. Preservar o comportamento de transação e as tentativas em caso de bloqueio temporário.

**Aceite quando** `py -B -m unittest chrome_studio_extension.tests.test_bridge -q` passar três vezes seguidas no Windows sem avisos de ligações abertas nem pastas temporárias residuais. Manter as verificações de corrupção e bloqueio.

### V2 · Tornar os testes JavaScript reproduzíveis

Comparar `package.json`, `tests/dom.test.js` e `tests/available-dom.test.js`. Alguns caminhos de capturas pressupõem execução a partir da raiz. A verificação anterior dos testes mais longos ficou incompleta. Executar cada ficheiro isoladamente e registar duração, dependências e o último caso concluído. Investigar temporizadores ou processos pendentes apenas quando o problema for reproduzível.

**Aceite quando** a execução normal terminar sozinha, as capturas ficarem numa única pasta de testes e os resultados distinguirem falhas de dependências ausentes. Confirmar os 15 testes anteriormente aprovados com `node --test chrome_studio_extension/tests/core.test.js chrome_studio_extension/tests/native-client.test.js`.

### V3 · Tornar a recuperação compreensível

Em `extension/panel.js`, `extension/history.js` e `extension/studio-recovery.js`, verificar como o painel representa três cenários já previstos pela arquitetura — ponte desligada, transferência em curso e confirmação final em falta. Reutilizar os estados existentes. Mostrar a última confirmação recebida e a próxima ação segura.

**Aceite quando** uma reconexão simulada recuperar a mesma tarefa, um evento duplicado contar uma vez e uma confirmação em falta conduzir à revisão sem repetir o envio. Validar com `tests/recovery.test.js`, `tests/worker.test.js` e `tests/history.test.js`. Reservar alterações ao fluxo de publicação para uma revisão própria.

## Ordem recomendada

Começar por **D1 → D2 → D3** para resolver problemas visíveis de leitura. Fazer **V1** a seguir para recuperar uma base de testes fiável. Retomar **D4 a D8**, depois **A1 a A3**, **M1 a M3**, **L1 a L3** e **V2 a V3**. Dentro de cada tarefa, registar o cenário inicial, a prova final e qualquer limitação antes de avançar.
