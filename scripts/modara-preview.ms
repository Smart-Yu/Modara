-- Run this file from the trusted Tools directory. Never resolve Python from the scene.
(
    try (
        local scriptPath = getSourceFileName()
        if scriptPath == undefined or not (pathConfig.isAbsolutePath scriptPath) then
            throw "Run modara-preview.ms from the Tools folder."
        local helper = (getFilenamePath scriptPath) + "modara-preview.py"
        if not (doesFileExist helper) then
            throw "Keep modara-preview.py next to this script."
        python.ExecuteFile helper throwOnError:true clearUndoBuffer:false
    ) catch (
        messageBox (getCurrentException()) title:"Modara"
    )
)
