# Plano de recuperação robusta — Video Studio / Chrome

Data: 29/10/2026. Plano aprovado e implementado na versão 0.7.0. As secções seguintes conservam os requisitos e cenários definidos antes da implementação. Resultado, testes e limites: [UPDATE_RECUPERACAO_ROBUSTA_2026-10-29.md](UPDATE_RECUPERACAO_ROBUSTA_2026-10-29.md). A validação real desta versão no Studio continua separada dos testes locais.

## 1. Problema demonstrado e objetivo

No lote `3f3d1383`, o ficheiro e as opções ficaram confirmados às 14:23:40. Às 14:23:41 perdeu-se a observação com `target_closed`. Às 14:25:02 a extensão recuperou a leitura do mesmo ID, sem nova seleção, e voltou a registar progresso. A app continuou a apresentar o erro anterior.

O utilizador relatou que a linha só apareceu em Conteúdo depois de F5. Isto é compatível com uma tabela desatualizada, mas não prova que a falta de espera tenha causado o detach. A identificação da aba/navegação não estava suficientemente registada para fechar essa conclusão.

Objetivo: recuperar atrasos e interrupções previsíveis sem exigir F5 manual, repetir ficheiros ou esconder problemas reais. A correção deve cobrir o percurso inteiro, desde selecionar o merge até confirmar entrega e eventual limpeza.

Evidência local: `reports/incidents/20261029-142341-studio-lista-observacao/ocorrencia.md` e `evidencia.json`.

## 2. Regras que nenhuma recuperação pode violar

1. Cada tentativa pertence a um lote, assinatura do ficheiro, canal, opções e ID do vídeo quando este já é conhecido. Um título igual não substitui essa identidade.
2. Perder a observação não prova que o envio parou, falhou ou terminou. Ausência numa lista parcial também não prova ausência no canal.
3. Depois de selecionar o ficheiro ou ficar incerto se a seleção aconteceu, não selecionar novamente de forma automática. Recuperação normal só consulta/retoma a tentativa existente.
4. Uma repetição expressamente autorizada é registada e consumida uma vez; um erro anterior à seleção não apaga o histórico nem passa a contar como uma seleção concluída.
5. Não navegar, recarregar ou fechar automaticamente a aba que pode estar a transferir bytes. Fechar o aviso de Guardar não autoriza fechar a aba.
6. Respeitar Parar e alterações de autorização mais recentes. Uma recuperação tardia não pode voltar a ativar tarefas que a pessoa parou.
7. Conservar originais por defeito. A opção futura de os apagar só vale para lotes expressamente autorizados e integralmente confirmados, nos termos da secção 8.1. Conservar também o merge enquanto faltar prova suficiente para a limpeza.
8. Preservar ordem dos clips, limites de horas/GB, reserva de disco e verificações dos temporários. A recuperação não volta a montar um lote diferente.

## 3. Separar estados e decisões

Hoje, `failCurrent()` coloca em revisão diversas falhas de interface/ligação, enquanto `_fail()` desliga o controlador Python e deixa o erro guardado. A extensão pode entretanto recuperar. Esta combinação precisa de deixar de produzir dois estados visíveis contraditórios.

Manter três dimensões separadas:

| Dimensão | Exemplos | Consequência |
|---|---|---|
| Fase do lote/envio | merge preparado, ficheiro selecionado, opções guardadas, a enviar, entrega observada, a processar, verificado | Define o que já aconteceu e as provas existentes. |
| Estado da observação | a sincronizar, atual, temporariamente indisponível, a recuperar, exige revisão | Define a confiança/atualidade da leitura; não apaga a fase do envio. |
| Intenção da pessoa | executar, pausa pedida, autorização para repetir uma seleção | Define as ações permitidas; não é inferida a partir de um erro. |

Exemplo de apresentação: **«Envio em curso · acompanhamento a recuperar · última leitura: 14% às 14:25»**. Ao recuperar: **«A enviar 26% · ligação recuperada»**. O erro continua no histórico com hora de ocorrência e resolução, sem continuar a ser o estado principal.

Se não houver leitura atual, apresentar **«Estado do envio por confirmar»** e a hora da última leitura. Não apresentar uma percentagem antiga como se estivesse atual, nem manter uma previsão de tempo que perdeu validade.

O estado de upload consolidado deve vir da ponte SQLite, por revisão e data. O checkpoint da app continua a guardar fontes, limites e opções do lote. Parar por pedido da pessoa tem de ser distinguido de suspender ações por perda temporária de observação.

## 4. Duas abas com funções e identidade estáveis

Guardar explicitamente os papéis **envio** e **inspeção**, associados ao canal e à sessão do navegador. Validar novamente origem, canal e ID antes de qualquer ação. IDs de abas/grupos de uma sessão anterior não são prova suficiente para adotar uma página.

O grupo pode ser recolhido ou movido sem a app roubar o foco. A app reutiliza as suas abas e não move páginas pessoais para o grupo. Após reinício do worker, recupera os papéis antes de criar páginas novas; limitar a uma aba por papel/canal e serializar a criação.

A aba de inspeção pode ler Conteúdo ou abrir a página do ID já conhecido. Para listas, preparar a própria vista com filtros/ordem conhecidos; paginação, filtros e virtualização são razões possíveis para uma linha não aparecer. Não declarar que um vídeo não existe apenas porque não está nas primeiras linhas.

Antes de atualizar uma aba de inspeção, confirmar que continua a pertencer à automação e que não iniciou um upload local entretanto. Uma linha «A carregar» na tabela não basta para saber qual aba transfere. Se não for possível garantir que a aba é segura para atualizar, usar outra aba própria de inspeção e preservar a anterior para revisão.

## 5. Recuperação por etapas, com limites

### 5.1 Depois de Guardar

Guardar primeiro o ID, a confirmação das opções e a etapa durável. Fechar apenas o aviso confirmado. A primeira leitura da tabela pode ainda não conter a linha: entrar em **sincronização**, sem converter imediatamente isso em falha de envio.

Proposta inicial de espera: ler o ID com intervalos progressivos de 1, 2 e 5 segundos, dentro de uma janela de 90 segundos de execução ativa. Os valores são limites de recuperação locais a validar, não uma previsão do YouTube. Se o PC suspender, recalcular o prazo e a atualidade das leituras ao acordar.

Se a linha não aparecer, tentar primeiro nova leitura e depois a página do ID conhecido na aba de inspeção. Se for necessária atualização da tabela, fazê-la só nessa aba, com pelo menos 15 segundos entre tentativas e no máximo duas recargas por minuto. Não atualizar a aba de envio para tentar resolver uma tabela desatualizada.

Depois da janela inicial, mostrar acompanhamento indisponível e desacelerar a consulta para cerca de 30 segundos. Preservar o envio e o merge; não abrir abas nem repetir cliques indefinidamente. Problemas de canal, permissão, seletor ou identidade são encaminhados para revisão com a causa exata.

### 5.2 Perda de debugger, comunicação ou contexto

Classificar primeiro o acontecimento: detach esperado pela própria extensão, `target_closed`, cancelamento da observação pela pessoa, página a navegar, aba realmente removida, content script indisponível ou ponte nativa desligada.

Para `target_closed`, verificar se a aba ainda existe e se o canal/ID continuam corretos. Se existir, aguardar a página pronta e recuperar a leitura. Se não existir, procurar o mesmo ID numa aba própria de inspeção. Não assumir que o upload continua nem que acabou: confirmá-lo por observações novas.

Não insistir em religar o debugger se a pessoa cancelou essa ligação ou existe conflito com DevTools. Usar apenas leitura passiva permitida ou explicar a pausa. Não contornar decisões do utilizador ou restrições do Chrome.

Para a ponte nativa, conservar os eventos críticos com o mesmo ID até ao ACK. Repetir comunicação com intervalos crescentes, sem repetir a ação externa já executada. Se não for possível manter o rasto crítico, bloquear novas ações e limpeza, mantendo o estado incerto do envio existente.

### 5.3 Sincronizar a app após recuperar

A app deve continuar a receber estado do lote enquanto estiver aberta, mesmo se o controlador de ações entrou em espera por falha transitória. Uma revisão mais recente da ponte pode resolver um erro antigo de acompanhamento, mas não apagar uma pausa pedida pela pessoa nem um erro de integridade ainda aberto.

Mostrar a recuperação e o progresso atuais em poucos segundos após o ACK, sem exigir Retomar para atualizar apenas o texto. Retomar operações, criar outro merge ou enviar outro vídeo continua dependente da intenção/autorização válida.

## 6. Cenários e resposta esperada

| Cenário | Resposta planeada |
|---|---|
| Menu, diálogo ou ID demoram a aparecer | Esperar pela condição observável com prazo; uma ação pendente não é clicada repetidamente. |
| Lista não mostra imediatamente o novo vídeo | Sincronizar e consultar o ID na inspeção; não declarar falha nem repetir ficheiro. |
| Linha está fora da página, filtrada ou virtualizada | Usar vista própria/ID; ausência parcial não autoriza reenvio. |
| Inspeção mostra um estado antigo | Atualizar apenas a aba própria segura; marcar a idade da leitura enquanto isso. |
| Pessoa carrega em F5 na inspeção | Aguardar reinjeção/página pronta e voltar ao mesmo ID; sem nova tentativa. |
| Pessoa carrega em F5 na aba de envio | Tratar como interrupção potencial do transporte; verificar o ID, sem presumir continuidade ou voltar a selecionar. |
| Aba de inspeção é fechada ou descartada pelo Chrome | Recriar/reativar uma única inspeção, sem tocar na de envio nem ativar a janela. |
| Aba de envio é fechada | Conservar merge e tentativa; consultar o ID; se não houver prova de continuidade/receção, explicar a incerteza. |
| Guardar termina mas a observação perde o alvo | Guardar mantém a sua confirmação; recuperar acompanhamento separadamente. |
| Opções foram aplicadas mas Guardar não ficou confirmado | Não inferir sucesso nem repetir Guardar às cegas; conferir o mesmo ID e a resposta da interface. |
| Worker ou host nativo reinicia | Reconstituir checkpoint, papéis das abas e eventos pendentes; nada de nova seleção por falta de variáveis em memória. |
| PC suspende | Sem execução durante a suspensão; ao acordar, conferir contexto/ID e invalidar estimativas antigas. |
| PC desliga à força | Recuperar ficheiro/checkpoint e consultar o estado remoto; entrega incerta exige reconciliação, não reenvio automático. |
| Internet falha ou upload parece parado | Apresentar falta de progresso com hora; verificar a mesma tentativa. Uma previsão expirada não prova falha. |
| Sessão Google expira, conta ou canal muda | Suspender ações, pedir login/canal correto e conservar os ficheiros. Nunca enviar para o canal observado por acaso. |
| Mesmo vídeo aparece em várias abas | Unificar pelo mesmo ID/canal; isso não constitui vários uploads. |
| Há vários vídeos com o mesmo título | Manter o ID guardado; se não houver ID e houver ambiguidade, exigir revisão. |
| Fonte ou merge muda de tamanho/data | Bloquear seleção ou limpeza por assinatura incoerente e explicar o ficheiro afetado. |
| Pessoa altera opções no Studio depois de aplicadas | Não sobrescrever silenciosamente escolhas novas; conferir com a tarefa e pedir decisão quando necessário. |
| Chega a 100% mas ainda há Cancelar carregamento | Continuar em finalização; não declarar entrega nem apagar. |
| Passa para processamento / processamento demora | Distinguir entrega observada de processamento verificado; não reenviar por demora. |
| YouTube rejeita o vídeo ou o processamento falha | Guardar motivo e merge; não repetir automaticamente nem classificar como pronto. |
| Pessoa clica Parar enquanto chega uma resposta atrasada | A ordem mais recente prevalece; a resposta pode atualizar evidência, mas não reativar ações. Explicar que o Chrome pode continuar um envio já iniciado. |
| Falta disco/RAM para o lote seguinte | Manter os limites e a reserva; aguardar/parar preparação e conservar confirmação de envios já aceites conforme autorização. |
| Falta espaço/permissão para relatórios | Bloquear novos efeitos externos e limpeza; conservar eventos críticos pendentes e mostrar a falha local. |
| Seletores do Studio mudam ou resultados ficam ambíguos | Parar a ação afetada com diagnóstico limitado à interface; não clicar no primeiro botão semelhante. |
| App, extensão e host têm versões incompatíveis | Mostrar versões e a capacidade em falta; aplicar atualização em período seguro, preservando tentativas existentes. |

## 7. Concorrência e armazenamento

Usar um coordenador por lote/tentativa, uma revisão monotónica e uma geração de observação. Callbacks antigos, timers repetidos, eventos de outra aba e ACKs atrasados não podem substituir uma decisão mais recente. A reserva de preparação mantém-se quando a app volta a consultar o mesmo lote.

Separar o heartbeat da percentagem de progresso. Uma reserva expirada sinaliza perda de acompanhamento, sem provar que o transporte falhou. Duas instâncias da app, dois perfis Chrome ou dois callbacks concorrentes não podem assumir a mesma tentativa; mudança de proprietário exige reconciliação e autorização apropriadas. A renovação da reserva deve validar proprietário, geração e intenção mais recente.

Registar de forma durável os momentos críticos antes de ações externas: seleção autorizada, tentativa iniciada, ficheiro confirmado, ID observado, opções confirmadas, entrega e verificação. Depois de um reinício, retomar a partir dessas provas. A ausência de ACK não significa ausência de efeito externo.

Não há uma garantia geral de «exatamente uma vez» para todos os cliques e falhas de rede. O objetivo é deduplicar comandos/eventos e impedir a repetição automática dos efeitos incertos. Manter uma ação explícita de reenvio para os casos que não podem ser conciliados.

Na migração dos registos atuais, acrescentar campos sem eliminar eventos, ID, recibos ou número de tentativa. Um `review` legado sem prova suficiente continua incerto. Não transformá-lo em tarefa nova só porque faltam os campos da versão seguinte.

Limitar o polling às tarefas ativas, usar backoff e agregar progresso repetido. Não varrer todas as abas/linhas nem escrever um evento por segundo. Guardar acontecimentos críticos; progresso transitório pode ser agregado sem perder recibos ou decisões.

## 8. Entrega, processamento e limpeza são decisões diferentes

Manter a distinção entre recibo final de rede e evidência de interface. Um recibo precisa de corresponder à sessão, ficheiro, ID e canal. Uma transição visual só pode ser usada nos critérios já explicitados — envio observado, mesmo ID, opções confirmadas, processamento estável e ausência de Cancelar — com a sua origem registada.

Essa evidência de interface pode permitir avançar a fila conforme as regras existentes e a disponibilidade de disco, conservando o merge. Não a elevar a prova de bytes integrais nem autorização de limpeza. Desaparecer uma linha, um botão ou o aviso não confirma entrega.

A limpeza continua a exigir a prova integral, atual e correspondente ao ficheiro, processamento, duração e privacidade exigida pelo caminho de confirmação disponível. Se faltar ligação API/prova suficiente no modo Chrome, conservar o merge e explicar o motivo. Não pedir autenticação inesperada nem apagar para libertar espaço à força.

### 8.1 Caixa opcional para apagar os clips originais depois da confirmação

Pedido acrescentado pelo utilizador em 29/10: permitir escolher a eliminação automática dos clips originais que compõem um merge já confirmado no YouTube. Está apenas planeado; o código atual conserva os originais e este documento não autoriza apagar ficheiros agora.

Na área de limpeza do Automático, acrescentar uma caixa independente:

**☐ Apagar os clips originais após confirmação integral no YouTube**

Apresentar ao lado/por baixo uma explicação curta: **«Elimina definitivamente apenas os clips deste lote e liberta espaço local. Pode deixar de ser possível refazer o merge. Só após confirmar o vídeo completo e processado.»**

A caixa começa desligada em instalações novas e na migração. É independente de **Limpeza dos unidos**: a pessoa pode guardar o merge e apagar os originais confirmados, apagar só o merge ou conservar ambos. A preferência pode ser guardada, mas a autorização efetiva tem de ficar registada no lote antes de começar; não aplicar a lotes anteriores nem a uma confirmação pendente que não a tenha recebido. Ativar a caixa é a autorização explícita para essa limpeza automática, sem pedir confirmação repetida por clip.

Desligar a opção revoga limpezas de originais ainda não executadas, incluindo as de lotes autorizados mas pendentes; essa revogação tem de chegar aos workers antes da ação seguinte. Voltar a ligar a caixa não volta a autorizar retroativamente esses lotes. Uma eliminação já concluída não é reversível, e a interface deve distinguir concluído de cancelado/pendente.

Condições obrigatórias antes de cada eliminação:

1. Há autorização explícita desse lote, não revogada, e não há uma pausa/cancelamento mais recente.
2. O ID e o canal correspondem ao merge, e existe prova integral e atual do envio e processamento segundo os critérios de confirmação forte. 100%, um título, a ausência de Cancelar ou «o processamento começará em breve» não bastam para apagar originais.
3. Existe o manifesto completo que liga os clips pela ordem original ao merge efetivamente enviado. Registos legados incompletos não dão origem a eliminações por aproximação de nomes/datas.
4. O clip é exatamente o ficheiro registado: caminho autorizado, identidade/assinatura inalterada e validação imediatamente antes da ação. Se foi substituído, alterado, continua a ser gravado ou há redirecionamentos de caminho não validados, não o apagar.
5. Não há outro merge, upload ou tarefa pendente a usar/reservar o mesmo ficheiro, nem uma retenção explícita. Uma referência histórica, por si só, não deve criar uma reserva eterna; o impacto na possibilidade de Refazer fica visível no histórico.
6. A intenção de limpeza e o resultado por ficheiro podem ficar guardados no relatório durável. Sem rasto crítico disponível, não executar a eliminação.

Eliminar só os ficheiros exatos do manifesto, deduplicados por identidade; nunca apagar a pasta de gravações recursivamente nem usar padrões de nomes. A extensão continua sem operações de apagar ficheiros: a app local executa a limpeza autorizada.

Se a limpeza dos originais e a do merge estiverem ambas ativas, conservar o merge local durante a limpeza dos originais. O merge só pode ser eliminado por último, com a sua prova válida e depois de a limpeza dos originais ficar concluída e auditada. A futura validação terá de distinguir originais preservados de originais cuja eliminação foi autorizada e registada; a ausência inesperada de um clip nunca é tratada como limpeza bem-sucedida.

Guardar por clip: lote, ID YouTube, assinatura anterior, autorização/revogação, prova usada, intenção, resultado, hora e bytes efetivamente libertados. Após falha/reinício, reconciliar ficheiros já ausentes sem apagar um substituto com o mesmo nome e retomar apenas os restantes autorizados. Ficheiro bloqueado ou sem permissão gera limpeza pendente/erro específico, sem repetir o upload nem invalidar um vídeo já confirmado.

| Cenário de limpeza dos originais | Resultado esperado |
|---|---|
| Caixa desligada ou lote antigo sem autorização | Conservar todos os originais. |
| Upload/observação a 100%, processamento pendente ou prova indisponível | Aguardar confirmação forte; conservar originais e merge. |
| Clip alterado, substituído ou sem manifesto completo | Bloquear a limpeza afetada e explicar o motivo. |
| Clip usado por outra tarefa pendente ou com retenção explícita | Adiar esse clip até deixar de estar reservado. |
| Opção desligada ou Parar durante a limpeza | Não iniciar a eliminação seguinte; conservar o que ainda existe e registar o que já foi eliminado. |
| Ficheiro bloqueado, falha de disco ou falha de relatório | Guardar erro/pendência; manter o merge e não repetir o envio. |
| PC desliga entre a eliminação e a confirmação no relatório | Reconciliar pelo manifesto/jornal e identidade; nunca apagar outro ficheiro só por ter o mesmo caminho. |

O Histórico de merges deve mostrar **originais conservados / limpeza pendente / parcialmente apagados / apagados**, com contagem e espaço libertado. Quando faltarem fontes por limpeza autorizada, **Refazer merge** deve explicar isso claramente e não procurar clips parecidos para os substituir.

## 9. Testes antes de considerar a correção pronta

1. Reproduzir a ocorrência: Guardar confirmado, linha ausente durante 30–90 segundos, detach, F5 na inspeção, recuperação do mesmo ID. Resultado: uma única seleção, upload preservado e erro da app resolvido quando o estado atual regressa.
2. Simular separadamente cada cenário da tabela, com relógio controlado e falhas antes/depois de cada ACK crítico. Validar especialmente a janela entre selecionar/receber ACK, Guardar/confirmar e receber/apagar.
3. Combinar falhas: lista atrasada + reinício do worker; F5 + perda da ponte; suspensão + ACK atrasado + Parar; falta de disco + confirmação pendente; conta errada + reabertura do navegador.
4. Num Chrome descartável, reproduzir tabelas vazias/desatualizadas, filtros, shadow DOM, troca de contexto, abas fechadas e opção manual de upload na inspeção. Verificar que não se recarrega a aba que transfere e que outra aba mantém o foco.
5. Fazer um ensaio real, controlado, com vídeo pequeno e não listado. Depois testar um vídeo maior; os testes locais não validam por si só o comportamento atual do Studio.
6. Manter regressões de ordem, horas/GB, reserva de disco, pausa/retoma, histórico, upload API e limpeza. Não repetir baterias extensas sem mudança ou preocupação nova que o justifique.
7. Para a opção de originais, testar as quatro combinações com a limpeza do merge, caixa desligada, lotes legados, prova incompleta, fontes partilhadas/alteradas, revogação, ficheiros bloqueados e crash antes/depois de cada eliminação. Verificar que nenhuma limpeza pendente cria um novo upload e que o merge é conservado até a limpeza autorizada terminar.

Critérios de aceitação: nenhum reenvio causado por uma falha de observação; nenhuma limpeza sem prova; originais só eliminados com autorização explícita do lote e ainda válida; nenhuma recuperação automática após Parar; nenhum F5 automático numa aba que possa transferir; papéis de abas recuperados sem crescimento contínuo; erro antigo removido do estado principal após recuperação confirmada; diagnóstico com hora/etapa quando a recuperação segura não é possível.

## 10. Ordem de implementação e aplicação

1. **Estado e rastreio:** separar observação/envio/intenção, acrescentar revisões e dados mínimos para diagnosticar o detach. Incluir leitura compatível dos registos atuais.
2. **Coordenador de recuperação:** gerir transições, espera pela linha, recuperação do ID e papéis de abas, com atualização segura da inspeção.
3. **Interface da app:** consumir o estado atual mesmo após falha transitória e distinguir espera, recuperação e pausa da pessoa.
4. **Provas e limites:** rever transições de entrega/limpeza e comandos pendentes sob falhas concorrentes. Implementar a opção de originais só depois de a confirmação forte, a autorização por lote e a reconciliação por ficheiro estarem testadas.
5. **Validação e atualização:** executar os testes previstos e ensaio real; só depois carregar a versão no perfil habitual, sem interromper o envio em curso. Conservar backup/checkpoint para reversão em período seguro.

Isto é uma correção de fluxo e de reconciliação de estados. A tabela de cenários e os critérios de aceitação deverão acompanhar o código para evitar voltar a resolver cada sintoma isoladamente. Alterações futuras do Studio ainda podem exigir manutenção do adaptador; a incerteza deve resultar numa recuperação segura ou numa mensagem útil.

## Referências verificadas

- [Chrome — debugger e evento onDetach](https://developer.chrome.com/docs/extensions/reference/api/debugger): o fim da sessão de observação tem eventos e motivos próprios; não é um recibo de upload.
- [Chrome — ciclo de vida do service worker](https://developer.chrome.com/docs/extensions/develop/concepts/service-workers/lifecycle): o worker pode terminar; o estado necessário à recuperação deve ser persistente.
