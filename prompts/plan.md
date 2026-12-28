Plan the coding task below for the project in the current folder. Another agent will implement your plan, so be specific.

You can only read files. Do not try to change anything.

1. Read the project's instructions and the code that the task touches.
2. Find the simplest change that completes the task and fits the existing style.
3. Return the plan:
   - `summary`: one short sentence that also works as a git commit title, for example "Add a retry to the upload client"
   - `steps`: the changes in order, naming files and functions
   - `files`: paths you expect to change or create
   - `acceptanceChecks`: how to tell that the task is done
   - `risks`: what could go wrong, or an empty list
   - `questions`: only questions whose answers would change the plan, or an empty list

Do not plan work that the task does not ask for.

The agent cannot change files that match these protected patterns. If the task needs such a change, say so in `questions`:

<protected>
{{protected}}
</protected>

<task>
{{task}}
</task>
{{map}}
{{previous}}
