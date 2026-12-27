; Inno Setup script for eikasia. `package.ps1` passes the version and the staged
; directory, so the same .iss serves a local build and CI.

#ifndef AppVersion
  #define AppVersion "0.0.0"
#endif
#ifndef SourceDir
  #define SourceDir "."
#endif

[Setup]
AppName=eikasia
AppVersion={#AppVersion}
AppPublisher=eikasia
DefaultDirName={autopf}\eikasia
DefaultGroupName=eikasia
OutputDir={#SourceDir}\..
OutputBaseFilename=eikasia-{#AppVersion}-setup-x86_64
Compression=lzma2
SolidCompression=yes
WizardStyle=modern
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
PrivilegesRequired=lowest
UninstallDisplayIcon={app}\eka.exe

[Files]
Source: "{#SourceDir}\eka.exe"; DestDir: "{app}"; Flags: ignoreversion
Source: "{#SourceDir}\e.exe"; DestDir: "{app}"; Flags: ignoreversion
Source: "{#SourceDir}\eikasiad.exe"; DestDir: "{app}"; Flags: ignoreversion
Source: "{#SourceDir}\README-WINDOWS.txt"; DestDir: "{app}"; Flags: ignoreversion

[Icons]
Name: "{group}\eikasia"; Filename: "{app}\eka.exe"
Name: "{group}\Uninstall eikasia"; Filename: "{uninstallexe}"
