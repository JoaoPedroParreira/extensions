# Extensões do Chrome

Código das extensões carregadas a partir de pastas locais no perfil do Chrome.

| Extensão | Pasta a carregar | Versão importada |
| --- | --- | --- |
| AI Chat Exporter | `ai-chat-exporter/` | 2.0.2 |
| Dark Mode Enforcer | `dark-mode-enforcer/` | 1.4.0 |
| Light Adblock | `light-adblock/` | 1.1.1 |
| Media Downloader & Screenshot | `media-downloader-screenshot/` | 2.1.0 |
| Video Studio · Chrome Companion (isolado) | `chrome_studio_extension/extension/` | 0.11.34 |

Para desenvolver a partir deste repositório, abre `chrome://extensions`, ativa o **Modo de programador** e usa **Carregar expandida** com a pasta indicada na tabela. Depois de editares os ficheiros, usa o botão de recarregar da extensão.

O [Video Studio](chrome_studio_extension/README.md) comunica com a aplicação através de uma ponte local no Windows. O código da ponte está em `chrome_studio_extension/bridge/`. O [Media Downloader](media-downloader-screenshot/README.md) também inclui um componente local opcional, em `media-downloader-screenshot/native/`.
