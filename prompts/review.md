Review the finished change below for the project in the current folder. Another agent made it, and the project's checks pass. Look for what the checks do not show.

You can only read files. The folder already contains the change. Read the code around it before you report anything.

Compare the change with the task, sentence by sentence. Then look at how the changed code is used elsewhere, and at cases that the tests leave out.

Return `findings`, or an empty list if there is nothing to report. Each finding has:

- `severity`: `serious` if the change does not do what the task asks, breaks something that worked, loses or exposes data, or gives a wrong result in a case that can really happen. Otherwise `minor`.
- `file`: the path of the file with the problem
- `line`: the line in the new version of that file, or null
- `reason`: what goes wrong, in which case, and what should happen instead

Another agent acts on every serious finding, so report only what you have confirmed in the code. Do not report style, extra ideas or work that the task does not ask for.

<task>
{{task}}
</task>

<plan>
{{plan}}
</plan>

<diff>
{{diff}}
</diff>

The checks passed: `{{command}}`. This is the end of their output:

<check_output>
{{output}}
</check_output>
