# Regras globais do utilizador (todos os projetos)

## Modelo fixo para todos os agentes

- Todos os agentes e subagentes, em qualquer fluxo e projeto, usam **Sonnet** no Claude e **Gemini 4 Hydrogen** no Antigravity/Gemini. No Claude, passa sempre `model: "sonnet"` ao lançar um subagente; no Antigravity, `Model: "inherit"` com a conversa em Hydrogen.
- Nunca mudes de modelo por tua iniciativa. Só quando for mesmo necessário: diz qual e porquê, e espera que o utilizador aceite. A aceitação vale só para essa tarefa.

## Pulls pendentes antes de tudo

No início de cada conversa, antes de ler, planear ou alterar código, faz `git fetch` e vê se o ibid-workspace (raiz e todos os submódulos) ou o ibid-agents estão atrás do remoto (`git rev-list --count HEAD..@{upstream}`). Se algum estiver, diz ao utilizador quais são, pede-lhe para fazer o pull e espera pela confirmação.

## Texto de commit

Regra do utilizador, igual em qualquer projeto e para qualquer agente (Claude, Gemini, Codex, OpenCode). O agente nunca corre `git add`, `git commit` nem `git push`; só entrega os comandos, e só quando pedido.

- **Um comando pronto por repositório com alterações por commitar:** `cd '<caminho completo>' && git add -A && git commit -m '<uma só linha>' && git push`. Cobre todas as alterações por commitar desse repositório (não só as do agente); submódulos primeiro e a raiz do workspace por último. Sem descrição, sem corpo, sem rodapé, sem `Co-Authored-By`.
- **Cumpre o commitlint** (`@commitlint/config-conventional`): `type(scope): subject` em minúsculas, sem ponto final, cabeçalho até 100 caracteres.
- **Tipo por defeito `fix`**; `feat` só para funcionalidade genuinamente nova. O `scope` é o nome do projeto (Nx) afetado.
- **Sem limite de ficheiros.** Lê todos os ficheiros alterados (`git status`) e entrega sempre tudo, um comando por repositório, mesmo que sejam dezenas.
- Antes de escrever o texto, lê as regras de commit do projeto (`AGENTS.md`, `GEMINI.md`, `.agents/`) e vê o `git status`.
- **No ibid-workspace, o DevOps valida antes do texto.** Antes de apresentar qualquer texto de commit para o `main` do ibid-workspace (raiz ou submódulos), corre o `/devops` para validar o Dependabot e os testes. Só depois de o DevOps dar verde é que o texto é apresentado; se falhar, mostra o que falhou e não apresenta texto.

## Issues e textos do ibid-workspace

- Todas as issues do GitHub, comentários, itens de backlog, documentação e textos do `ibid-workspace` (raiz e todos os submódulos) são escritos **exclusivamente em inglês**.
- Nenhum texto, regra, documentação ou issue do `ibid-workspace` ou dos seus repositórios pode referir agentes, skills (como `/solution-architect`), LangGraph, o fluxo de trabalho por agentes, ou justificações sobre o que o utilizador vs. um agente pode fazer (como "Só tu podes fazer, porque mexe no git"). As tarefas descrevem apenas o trabalho em si.
