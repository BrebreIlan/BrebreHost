
Option Explicit

Dim shell, fso, projectFolder, http
Dim connected, i, command

Set shell = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")

' Dossier principal de BrebreHost
projectFolder = fso.GetParentFolderName(WScript.ScriptFullName)

' Se placer dans le dossier du projet
shell.CurrentDirectory = projectFolder

' Vérifier si le backend fonctionne déjà
connected = False

If BackendReady() Then
    connected = True
Else
    ' Démarrer Node.js discrètement
    command = "cmd.exe /c node backend\server.js"
    shell.Run command, 0, False

    ' Attendre que le backend soit disponible
    For i = 1 To 30
        WScript.Sleep 1000

        If BackendReady() Then
            connected = True
            Exit For
        End If
    Next
End If

If connected Then
    shell.Run "http://127.0.0.1:3001/"
Else
    MsgBox "Impossible de démarrer BrebreHost." & vbCrLf & vbCrLf & _
           "Vérifie que Node.js est installé et que le fichier backend\server.js existe.", _
           vbCritical, "BrebreHost"
End If


Function BackendReady()
    On Error Resume Next

    Set http = CreateObject("MSXML2.XMLHTTP")

    http.Open "GET", "http://127.0.0.1:3001/api/servers", False
    http.Send

    BackendReady = (Err.Number = 0 And http.Status = 200)

    Err.Clear
    Set http = Nothing

    On Error GoTo 0
End Function
