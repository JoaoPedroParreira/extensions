# Light Adblock 1.1

Extensão local para Chrome e Edge (Manifest V3). Bloqueia pedidos a domínios de publicidade/rastreio, oculta espaços publicitários conhecidos e permite exceções por site.

## Instalar / atualizar

1. Abre `chrome://extensions` ou `edge://extensions`.
2. Ativa o modo de programador e escolhe **Carregar expandida**.
3. Seleciona esta pasta. Se já estiver instalada, carrega em **Recarregar** na extensão.
4. Recarrega os separadores abertos. Fixa a extensão na barra para abrir o painel rápido.

## Controlos

- **Proteção global**: ativa/desativa regras de rede e limpeza visual.
- **Pausar neste site**: acrescenta o domínio às exceções. Para remover uma exceção, usa as definições; uma exceção do domínio principal também cobre os subdomínios.
- **Listas**: um domínio ou URL por linha; aceita domínios internacionais e remove duplicados. As exceções ganham prioridade sobre bloqueios.
- **YouTube**: oculta publicidade do feed e tenta usar o botão de saltar ou avançar apenas vídeos marcados como anúncios pelo leitor.
- **Sobreposições**: oculta algumas janelas de paywall já identificadas. Não recupera artigos que o servidor não enviou.
- **Avisos anti-adblock**: oculta janelas conhecidas; não garante invisibilidade.

As definições são guardadas em `chrome.storage.sync`, podendo sincronizar através da conta do navegador. A extensão não envia telemetria própria. As permissões de acesso aos sites permitem filtrar pedidos e executar a limpeza; `activeTab` permite identificar o site quando abres o painel.

## Alterações da revisão

Corrigido o carregamento das opções booleanas; exceções passam a cobrir pedidos do site e filtragem visual; erros de regras chegam à interface; atualizações de regras são serializadas. Adicionado painel rápido, proteção global, controlos separados, interface portuguesa responsiva e modo escuro.

Removidos o Hard Freeze (cancelava temporizadores de todo o site), alterações a `fetch` e objetos globais, seletores demasiado amplos e verificações com intervalos permanentes. A limpeza usa CSS reversível e verificações agrupadas de 200 ms, sem execução em páginas ocultas.

A lista de rede incluída é pequena e local: esta extensão não oferece a cobertura de listas grandes atualizadas automaticamente. Anúncios no YouTube e sobreposições dependem da estrutura de cada site.

## Validação

Executa `node test.cjs` para testar domínios, exceções, ficheiros do manifesto, regras, concorrência, desativação e recuperação de erros. Verifica manualmente no navegador: guardar/reabrir opções, pausar um site, desativar globalmente, navegação no YouTube e funcionamento normal de páginas com diálogos. Recarrega a página depois de mudar exceções para reaplicar regras de rede à hierarquia de frames.

API de regras: https://developer.chrome.com/docs/extensions/reference/api/declarativeNetRequest

## Correção 1.1.1 — Observador e Público

O banner da campanha de 50.000 assinantes do Observador é um elemento interno `toaster-50000`, não um pedido a uma rede de anúncios. Foi acrescentado um filtro específico, controlado pela opção Limpeza visual. As exceções por site continuam a ter prioridade.

Paperblock passa a incluir o contentor `#piano--paywall-bottom` do Público e a remover a limitação visual de `#story-body`. Quando existe `articleBody` num NewsArticle/Article JSON-LD da própria página, a extensão acrescenta apenas a continuação que coincide com o início do artigo. Usa texto simples, não HTML, e desfaz a alteração quando a proteção é desligada. Não obtém dados externos nem inventa conteúdo.

No artigo `https://www.publico.pt/2026/10/09/politica/reportagem/noites-branco-150-pessoas-ajudinha-ia-fez-oe2027-2190775`, a inspeção de 10/10/2026 encontrou um único parágrafo e nenhum articleBody nos dados estruturados. A limpeza visual não disponibiliza a continuação deste artigo. Esta limitação permanece; a versão 1.1.1 não deve ser apresentada como desbloqueio integral desse caso.

A caixa de escolha de conta Google das imagens é uma interface de início de sessão; os filtros novos não bloqueiam o início de sessão.
