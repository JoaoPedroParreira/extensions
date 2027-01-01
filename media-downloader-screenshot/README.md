# Media Downloader · 2.1.0
Extensão para Chrome/Edge. Os downloads diretos não têm dependências externas. O YouTube requer um auxiliar local opcional com Node.js 22+, yt-dlp e FFmpeg.

## Instalação
1. Abra chrome://extensions (ou edge://extensions).
2. Ative o modo de programador.
3. Escolha **Carregar expandida** e selecione esta pasta.
4. Se já estava instalada, clique em **Recarregar** e atualize as páginas abertas.

## Funcionalidades
- Imagens, GIFs e vídeos encontrados no DOM, respostas JSON e pedidos de rede.
- Pesquisa, filtro de tamanho, ordenação, seleção e downloads em lote.
- Temas claro/escuro, miniaturas carregadas progressivamente e paginação.
- Explorar página: avança um ecrã para carregar conteúdo lazy.
- Captura PNG da área visível.
- Atualização automática a cada três segundos enquanto o painel está aberto.
- Streams HLS/DASH identificados com opção de copiar a ligação.

O filtro 200 px exige pelo menos 200 px em ambas as dimensões; imagens ainda sem dimensões conhecidas continuam visíveis. Escolha Todos para incluir ícones e imagens pequenas. A seleção mantém-se ao trocar filtros e separadores; o botão indica o total selecionado.

## Limitações
A deteção genérica não combina segmentos HLS/DASH nem áudio/vídeo separados. O auxiliar do YouTube usa yt-dlp e FFmpeg para combinar áudio/vídeo; não remove DRM. Recursos blob não têm um endereço reutilizável fora da página: nesses casos copia-se a ligação da página. Alguns sites requerem autenticação, bloqueiam downloads ou usam endereços temporários. Páginas internas do navegador e algumas páginas protegidas não permitem análise. A captura inclui apenas a área visível. A deteção cobre o documento principal; conteúdo de iframes não é analisado pelo scanner DOM.

## Privacidade e permissões
Não envia conteúdo para serviços externos de conversão. O auxiliar do YouTube liga-se ao YouTube e respetivos servidores para descarregar o vídeo solicitado. O acesso aos sites permite análise local e deteção de pedidos de vídeo. downloads permite guardar ficheiros; activeTab/scripting permitem captura e recuperação do scanner; storage mantém a cache de rede em memória da sessão, inclusive após suspensão do service worker. Os dados de cada separador são limpos na navegação e ao fechar. O tema fica guardado localmente. nativeMessaging permite comunicar com o auxiliar instalado no computador; só páginas da extensão podem iniciar pedidos ao auxiliar, que aceita apenas ligações HTTPS de vídeos do YouTube.

## Verificação
Execute: node --test tests/regression.test.cjs
Os testes cobrem reinjeção, deduplicação, imagens lazy, fetch sem espera pela inspeção, XHR JSON, classificação de streams, cache após reinício do worker e validação de downloads.
Teste também no navegador: imagens/GIFs, vídeo MP4, HLS/DASH, scroll, downloads individuais/em lote, captura, mudança de tema e páginas internas.

## Correção para o X (2.0.1)
As variantes de um mesmo vídeo são agrupadas pelo identificador do CDN. A deteção estruturada escolhe o MP4 de maior bitrate e conserva a miniatura e o texto da publicação, quando disponíveis. Pedidos de áudio e segmentos conhecidos são excluídos. Quando é possível associar o player à miniatura, o vídeo visível/em reprodução surge primeiro e o player blob é substituído pelo ficheiro direto. O painel pode incluir vídeos de publicações já carregadas no feed.

Depois de atualizar a extensão, recarregue também o separador do X para instalar o novo intercetor antes dos pedidos da página.

## YouTube (2.1.0)
O vídeo atual é identificado pela ligação watch/shorts/live, com título e miniatura próprios. Players blob, anúncios e pedidos parciais não aparecem como ficheiros diretos. O botão Descarregar usa o auxiliar local; se este não estiver configurado, abre um guia com comandos e o ID exato da extensão. Também pode abrir o guia pelo botão ⚙ do cartão.

1. Recarregue a extensão e o separador do YouTube.
2. No cartão do vídeo, clique em ⚙.
3. Instale as ferramentas indicadas e execute o comando de configuração apresentado. O script native/setup.ps1 cria a configuração local e regista o auxiliar em HKCU para Chrome/Edge.
4. Clique em Verificar auxiliar. Depois use Descarregar.

O download continua ao fechar o painel, enquanto o navegador permanece aberto. O resultado é guardado em Downloads/MediaDownloader e o estado aparece no cartão ao reabrir. Não se importam cookies do navegador; vídeos que requerem autenticação podem falhar. A combinação prefere MP4 + M4A e usa os formatos alternativos disponíveis. O resultado final depende dos formatos disponibilizados pelo YouTube e da versão de yt-dlp.

Para caminhos personalizados: native/setup.ps1 aceita -YtDlpPath e -FfmpegPath. A configuração é específica do ID da extensão e do caminho desta pasta. Para remover o registo, execute native/uninstall.ps1; conserva ferramentas e vídeos.

Fontes: https://github.com/yt-dlp/yt-dlp e https://github.com/yt-dlp/yt-dlp/wiki/EJS e https://developer.chrome.com/docs/extensions/develop/concepts/native-messaging

A validação automatizada cobre 9 casos, incluindo identificação do YouTube, navegação SPA, ausência de auxiliar, validação das ligações e argumentos do download. Não foi realizado um download real do YouTube: yt-dlp e FFmpeg não estão instalados neste ambiente e falta registar o auxiliar para o ID da extensão.
