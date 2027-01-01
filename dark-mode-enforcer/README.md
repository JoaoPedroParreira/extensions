# Dark Mode Enforcer — 1.3.2

Extensão Manifest V3 para Chrome e Edge.

## Instalar ou atualizar

1. Abre chrome://extensions ou edge://extensions.
2. Ativa o modo de programador e escolhe **Carregar expandida**, selecionando esta pasta.
3. Para atualizar uma instalação existente, clica em **Recarregar** na extensão.
4. Recarrega os separadores abertos.

## Funcionamento

Nos sites normais, a extensão deteta fundos claros sólidos e aplica a paleta escolhida. No modo automático, se o site já tiver tema escuro, a extensão não aplica nenhuma cor, mesmo a painéis claros dentro desse site. A opção Forçar permite sobrepor essa deteção explicitamente.

Não usa um filtro global: evita a alteração de fotografias e os efeitos desse filtro na posição de elementos fixos. As mudanças nos sites normais limitam-se à cor dos fundos e do texto neutro/links que ficaria pouco legível. Não altera tamanhos, posições, visibilidade nem conteúdo. Imagens e vídeos mantêm sempre as cores originais. A desativação e as exceções por domínio repõem o aspeto original.

O Google Sheets tem tratamento próprio: cores diretas na interface e conversão das operações de pintura das células, mantendo drawImage intacto.

## Controlos

- Ativação global.
- Temas Black, neutro, violeta, azul, castanho e âmbar.
- Brilho, contraste e saturação da paleta aplicada.
- Por domínio: automático, forçar ou manter o original.
- Conversão da folha do Google Sheets e botão para repor os ajustes.

As definições são sincronizadas entre separadores e preservadas nas atualizações. O processamento de conteúdos dinâmicos usa lotes pequenos e não escreve no armazenamento durante cada movimento de um slider.

## Compatibilidade

A abordagem geral abrange fundos sólidos em elementos HTML. Gradientes, conteúdo dentro de imagens/canvas, shadow DOM fechado e frames de outra origem podem precisar de tratamento próprio. A extensão não promete converter todo o conteúdo de todos os sites. Páginas internas do navegador e lojas de extensões bloqueiam scripts.

A integração do Sheets depende do motor de desenho e dos seletores do Google. Não modifica o documento. Imagens continuam originais; fundos das células recebem o tema. Gradientes, padrões, WebGL e desenhos em workers podem não ser convertidos.

## Verificação

    node --test tests/extension.test.cjs

Os testes de navegador requerem Playwright e Chrome instalado:

    node tests/adaptive-browser.cjs
    node tests/sheets-browser.cjs
    node tests/sheets-ui-browser.cjs
    node tests/popup-browser.cjs

O teste adaptativo reproduz os estilos reais observados no spoiler JOHTO HIDDEN ITEMS do fórum PokeMMO: parágrafos com fundo #f7fafc e texto #353c41 num site escuro. Verifica expansão, conteúdo novo, dropdown, cores modernas OKLCH, temas, contraste, preservação de imagens, geometria, posições fixas e reposição ao desativar.

Os testes do Sheets verificam grelha, fotografias, barras, avisos opacos, fundos inferiores, elementos dinâmicos e mudança de paleta. São páginas controladas em Chrome; não equivalem a validação completa em todos os sites.


## Respeitar temas nativos (1.3.2)

Revertidos os ajustes específicos da versão 1.3.1 para Gmail. A deteção de tema escuro agora impede efetivamente a aplicação de cores em modo automático. Além de html/body, verifica os fundos visíveis de painéis internos, para aplicações que deixam html/body claros ou transparentes.

Mudar o tema da extensão não recolore um site que já é escuro. Se a preferência desse domínio estiver em Forçar, seleciona Automático para respeitar o tema original. Os ajustes de Sheets também respeitam essa deteção: a conversão pode ser ativada explicitamente com Forçar.

    node tests/native-theme-browser.cjs

O teste verifica uma aplicação escura com html/body claros, um painel branco que deve permanecer original, alterações das preferências, ativação explícita e reposição ao voltar para Automático.

## Contraste e estabilidade (1.3.3)

As cores saturadas do texto, como azul-escuro, também são verificadas contra o fundo efetivo após a conversão. Se o contraste for insuficiente, a cor é ajustada em direção a uma tonalidade legível, mantendo a família da cor. Texto com contraste suficiente e texto branco sobre badges escuros são preservados. Fotografias e imagens de fundo continuam excluídas.

A deteção mede o aspeto original da página sem as cores da extensão e sem transições de cor em curso. Elementos convertidos não animam mudanças de cor/fundo; mantêm transições comuns de opacidade, transformação, sombra e filtro. Sites com tema escuro nativo continuam intactos em modo automático.

    node tests/contrast-stability-browser.cjs

O teste usa as cores originais observadas na página 12axes: fundo rgb(244,241,232) e títulos rgb(45,71,120), além de azul-marinho mais escuro. Verifica contraste mínimo de 4.5:1, badges legíveis e zero frames brancos ou desativados durante alterações repetidas de classes com transições CSS. A página real foi inspecionada para recolher as cores; o teste de conversão corre numa página controlada.

## Google Docs (1.4.0)

A interface do Docs e as páginas do documento são tratadas separadamente. A conversão geral não recolore a interface nativa do Docs. Um adaptador próprio converte operações de desenho em páginas claras, preservando páginas já escuras e chamadas drawImage. O documento e a sua formatação não são editados.

Em Personalizar, a opção **Escurecer páginas claras no Google Docs** permite desligar o adaptador. O interruptor global e a opção **Manter o original** também o desligam. Após atualizar, recarrega a extensão e o separador inteiro: o adaptador precisa de arrancar antes dos scripts do Docs.

    node tests/docs-browser.cjs

O teste verifica uma interface escura com uma página branca e uma página preta, cores numa página escura, imagem sem alteração dos píxeis e desativação. É um cenário controlado: os documentos dos screenshots não estavam acessíveis. O motor do Docs pode usar caminhos não abrangidos por este adaptador, incluindo glyphs desenhados por caminhos, workers, WebGL e conteúdo rasterizado. Não se garante cobertura desses casos.
