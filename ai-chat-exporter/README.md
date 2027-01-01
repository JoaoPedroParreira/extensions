# AI Chat Exporter 2.0

Extensão Manifest V3 para Chrome e Edge. Exporta conversas carregadas no ChatGPT, Claude e Gemini para PDF, Markdown, JSON e texto; permite copiar Markdown e exportar várias conversas encontradas na barra lateral.

## Instalar ou atualizar

1. Abre `chrome://extensions` ou `edge://extensions`.
2. Ativa o modo de programador.
3. Escolhe **Carregar sem compactação** e seleciona esta pasta. Se já está instalada, usa **Recarregar**.
4. Atualiza o separador da conversa e abre a extensão.
5. Escolhe PDF e espera que o separador de pré-visualização indique que o ficheiro foi guardado.

## Alterações

- Nova interface em português, navegação por teclado, pesquisa e contador de seleção.
- Exportação individual lê o separador atual e mantém-no aberto.
- Botão de copiar implementado; texto simples separado do Markdown.
- PDF usa a formatação HTML das mensagens, preservando tabelas, listas e código.
- Imagens são incorporadas: primeiro tenta a imagem já carregada, depois dados locais/blob e, finalmente, obtenção pelo serviço da extensão. Aguarda a descodificação antes de renderizar.
- Renderização por mensagem, com divisão em páginas A4, para evitar uma única imagem gigante para a conversa inteira.
- Imagens inacessíveis deixam um aviso visível; a pré-visualização oferece nova tentativa em caso de falha.
- Estado da fila guardado em storage; timeout via alarms; resultados duplicados ou de separadores diferentes são ignorados.
- Não limpa as preferências, não injeta código em todos os sites e não altera requestAnimationFrame das páginas.
- Dados temporários do PDF são apagados após guardar; em caso de erro ficam disponíveis para repetir.

## Permissões e limitações

A permissão de acesso a HTTPS permite ler os serviços suportados e obter imagens dos respetivos servidores/CDNs; o script de leitura só é injetado ao usar a extensão. Não existe um servidor externo de processamento.

As interfaces dos serviços podem mudar. Só são exportáveis mensagens e conversas que o site consiga carregar no DOM. Histórico virtualizado, anexos disponíveis apenas para download, imagens protegidas por autenticação que recusem a obtenção e elementos canvas/SVG podem exigir adaptações adicionais. O PDF é composto por imagens das mensagens: o texto no PDF não é selecionável. Blocos muito longos podem ser divididos a meio de uma linha na passagem de página.

As imagens maiores que 15 MB são recusadas na obtenção remota. Exportações PDF muito grandes podem ultrapassar a quota de armazenamento do navegador. O navegador tem de permanecer aberto durante o trabalho.

## Verificação

Executar `node --test tests/background.test.cjs`.

Cinco testes cobrem exportação individual, resultados duplicados, entrega dos dados ao gerador PDF, timeout e validação de pedidos. Os quatro scripts passam a verificação de sintaxe com `node --check`. A validação visual e a obtenção de imagens autenticadas precisam de uma conversa real aberta no navegador.

## Correções 2.0.1

- Remove o fallback `div.text-base`, que interpretava títulos da barra lateral como mensagens.
- Extrai apenas elementos específicos de mensagens dentro de `main`/`role=main`; exclui navegação e barra lateral.
- Espera até 45 segundos pelas mensagens e confirma o endereço da conversa pedida pelo lote.
- Pesquisa os contentores com scroll a partir dos links e dos seus antepassados, percorrendo o histórico por etapas e acumulando resultados mesmo quando a lista é virtualizada.
- Aguarda várias tentativas sem novos resultados no fundo da lista; o limite de tempo é comunicado e não existe um limite de 55 conversas.
- Apresenta o número de conversas encontradas durante a pesquisa e restaura a posição de scroll.

Testes de DOM: `node --test tests/dom.test.cjs` (requer Playwright e Chrome instalado). Os cenários incluem página inicial, títulos laterais, mensagens reais, uma lista virtualizada com 120 conversas e limite de pesquisa. São páginas de teste locais no Chrome, não testes contra a conta real do ChatGPT. A pesquisa continua dependente das conversas que o site disponibiliza na barra lateral.

## Correções 2.0.2

- Exportação em lote abre a conversa em primeiro plano, permitindo ao site carregar e renderizar as mensagens sem a suspensão típica dos separadores ocultos.
- O PDF usa a API de downloads da extensão e só apaga os dados temporários após confirmação de conclusão. Download interrompido mostra erro e permite repetir.
- Fechar a pré-visualização antes de terminar desbloqueia o estado da exportação.
- Botão de cancelar para interromper trabalhos presos, incluindo a leitura no separador atual.
- Permissão unlimitedStorage para evitar a quota normal de 10 MB ao exportar imagens e lotes grandes. Continua a depender da memória e do espaço livre disponíveis.

Testes completos: `node --test tests/background.test.cjs tests/dom.test.cjs tests/pdf.test.cjs` com Playwright instalado. O teste PDF executa o gerador e a biblioteca reais no Chrome, verificando o documento binário, imagens e tratamento de download cancelado; a API de downloads é simulada nestes testes.
