Option Explicit
Dim args, shell, code
Set args = WScript.Arguments
If args.Count <> 2 Then WScript.Quit 2
Set shell = CreateObject("WScript.Shell")
Do
  code = shell.Run(Chr(34) & args(0) & Chr(34) & " " & Chr(34) & args(1) & Chr(34), 0, True)
  If code = 0 Or code = 2 Then WScript.Quit code
  WScript.Sleep 15000
Loop
