# Recuperação do Studio e limpeza opcional de originais — 0.7.0

Implementação autorizada em 29/10/2026, a partir de `PLANO_RECUPERACAO_ROBUSTA.md`. Cópia anterior: `.update-backup-recovery-20261029-150038` na raiz do projeto. A opção de apagar originais começa desligada e não foi aplicada aos lotes pessoais já existentes.

## Causa e correção

No incidente documentado, Guardar e o ficheiro ficaram confirmados antes de `target_closed`. A extensão recuperou o mesmo ID, mas a app continuou a mostrar a falha antiga. A tabela só aparecer após F5 é compatível com Conteúdo desatualizado; isso não demonstra que a demora da tabela tenha causado o detach.

- O checkpoint de opções guardadas passa a existir **antes** de tentar fechar o aviso. Perder o contexto nessa janela já não apaga essa confirmação.
- Fase do envio, estado do acompanhamento e intenção do utilizador passam a ser separados. Revisões e gerações rejeitam progresso, erros e timers de uma observação substituída.
- Lista vazia/atrasada e detach após Guardar recuperam o **mesmo ID**. Não há nova seleção de ficheiro nem nova tentativa por falta de uma linha.
- Recuperação com intervalos de 1/2/5 segundos durante a janela inicial de 90 segundos ativos, depois cerca de 30 segundos. Suspensões longas não são contadas integralmente como tempo de execução.
- Leitura sem resposta tem prazo. A perda da ponte conserva os eventos até ACK e volta a agendar recuperação, mesmo que falhe a publicação do próprio erro.
- A app recebe leituras novas mesmo com o controlador parado por erro. Corrige o texto sem reativar tarefas. Percentagem antiga é identificada como última leitura e a previsão desatualizada é retirada. **Parar continua a prevalecer.**

## Separadores, alterações manuais e concorrência

- Grupo `Video Studio · YouTube`, com papéis persistentes para envio e inspeção, associados à sessão do navegador. Reiniciar o worker pode recuperar os papéis; reiniciar o navegador não torna IDs reciclados numa prova de propriedade.
- Só a inspeção própria, com token ainda válido, sem upload local/formulário/interação manual, pode navegar para Conteúdo ou para a página do ID. Nunca é feito F5 automático na aba que pode estar a transferir.
- Mínimo de 15 segundos entre atualizações e máximo de duas por minuto. Uma aba que perdeu a proteção é conservada; prepara-se uma inspeção própria em segundo plano, sem ativar a janela.
- Canal trocado, ID ambíguo, falha explícita do Studio e edições humanas no formulário ficam para revisão. Detalhes já confirmados não são silenciosamente substituídos numa retoma.
- Criação, intenção de atualização, atualização da inspeção e perda do token ficam no rasto, com aba, hora, lote e geração. Detach e recuperação mantêm o respetivo motivo.
- O host confere a versão da extensão. Uma versão antiga pode ler o estado e entregar provas fortes já obtidas, mas não iniciar novas ações incompatíveis.
- Uma reserva Windows impede duas instâncias novas da mesma instalação de alterarem a mesma fila. O Windows liberta-a depois de um crash.

## Caixa de apagar originais

**Automático → Limpeza dos unidos → Apagar os clips originais após confirmação integral no YouTube.** Independente de conservar/apagar o merge.

1. Desligada por defeito. Ligar só autoriza lotes novos; os antigos continuam sem autorização. Desligar revoga pendentes e voltar a ligar não desfaz essa revogação.
2. Autorização liga lote, lista ordenada, assinaturas, pasta e identidades dos ficheiros. Não elimina pastas nem procura clips por nomes parecidos.
3. Exige prova remota recente do mesmo ID, tamanho integral, privacidade e processamento concluído. **100%, processamento pendente ou apenas título/ID não chegam.** Mantém a confirmação forte anterior, sem a substituir por observação da interface.
4. Confere fontes reservadas, Parar, revogação, ficheiro alterado/substituído, links e permissões. A eliminação no Windows usa o mesmo handle para validar a identidade e remover, impedindo substituição concorrente nesse intervalo. A proteção também passa a ser usada na limpeza do merge.
5. Intenção e resultado por clip ficam em SQLite com sincronização FULL. Um crash entre remover e gravar o resultado é reconciliado sem remover substitutos. Bytes incertos não são contabilizados como espaço recuperado.
6. Originais primeiro; merge por último. Erro, bloqueio ou limpeza parcial conservam o merge e ficam pendentes, sem repetir o upload. A opção manual conserva o merge mesmo quando os originais foram limpos.
7. Histórico mostra conservados, pendentes, parcialmente apagados, apagados ou revogados, contagem e GB. Refazer explica fontes indisponíveis por limpeza autorizada.

Diário adicional: `reports/source_cleanup.sqlite3`; histórico: `reports/merge_history.sqlite3`; eventos gerais: `reports/events.sqlite3`; rasto da extensão: `chrome_studio_extension/data/studio_bridge.sqlite3`. O conteúdo de vídeos não atravessa a ponte e a extensão continua sem apagar ficheiros.

## Validação e aplicação

Validados **234 testes Python distintos** (incluindo a repetição da classe afetada) e **74 testes JavaScript**, sem falhas por resolver. A app atualizada foi aberta e a caixa de apagar originais foi conferida desligada, sem autorizações para lotes existentes. A extensão ainda precisa de recarga em período seguro.

Resultados e ficheiros exatos dos testes ficam em `studio-recovery-validation.json`, na raiz. Incluem Chrome descartável com HTML local, worker real com ponte simulada, Native Messaging por pipes, SQLite real, eliminação por handle em ficheiros descartáveis e união de pequenos MP4 por FFmpeg com upload/YouTube simulados.

A primeira bateria de regressão encontrou um timeout de 5 segundos num teste de falha de exportação sob carga. O teste isolado passou; a janela assíncrona foi ajustada para 15 segundos, mantendo todas as verificações de erro, saída anterior e temporários. A classe afetada foi executada novamente. Os relatórios conservam também a falha inicial.

Nenhum teste de upload real foi iniciado nesta atualização, nenhum vídeo pessoal foi reenviado e nenhuma limpeza de originais foi autorizada para os lotes anteriores. Testes locais não garantem que uma alteração futura do Studio seja reconhecida, nem conseguem acelerar o processamento interno do YouTube.

Para carregar o novo código: terminar qualquer transferência atual do Chrome, reiniciar a app e recarregar **uma vez** a extensão já instalada em `chrome://extensions`. Não reinstalar nem alterar a pasta: `chrome_studio_extension/extension`. A ativação efetivamente realizada nesta sessão fica indicada no JSON de validação. A retoma do lote existente continua a ser observação do ID, respeitando a pausa guardada; não é um reenvio.
