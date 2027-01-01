; Setup pages and Windows registration, included by electron-builder.

; Keep the folder that earlier one-click installers used. Existing installations then
; update in place, and shortcuts and the login item stay valid.
!define /redef APP_FILENAME "hajjaj-mail"

!macro customWelcomePage
  !insertmacro MUI_PAGE_WELCOME
!macroend

; Install for the current user only, so setup and updates never need an administrator.
!macro customInstallMode
  StrCpy $isForceCurrentInstall "1"
!macroend

!define HAJJAJ_MAIL_PROGID "HajjajMail.Url.Mailto"
!define HAJJAJ_MAIL_CALENDAR_PROGID "HajjajMail.File.Calendar"
!define HAJJAJ_MAIL_CAPABILITIES "Software\Hajjaj Mail\Capabilities"

!macro customInstall
  WriteRegStr SHCTX "Software\Classes\${HAJJAJ_MAIL_PROGID}" "" "Hajjaj Mail link"
  WriteRegStr SHCTX "Software\Classes\${HAJJAJ_MAIL_PROGID}" "URL Protocol" ""
  WriteRegStr SHCTX "Software\Classes\${HAJJAJ_MAIL_PROGID}\DefaultIcon" "" '$INSTDIR\${APP_EXECUTABLE_FILENAME},0'
  WriteRegStr SHCTX "Software\Classes\${HAJJAJ_MAIL_PROGID}\shell\open\command" "" '"$INSTDIR\${APP_EXECUTABLE_FILENAME}" -- "%1"'

  WriteRegStr SHCTX "Software\Classes\${HAJJAJ_MAIL_CALENDAR_PROGID}" "" "Calendar file"
  WriteRegStr SHCTX "Software\Classes\${HAJJAJ_MAIL_CALENDAR_PROGID}\DefaultIcon" "" '$INSTDIR\${APP_EXECUTABLE_FILENAME},0'
  WriteRegStr SHCTX "Software\Classes\${HAJJAJ_MAIL_CALENDAR_PROGID}\shell\open\command" "" '"$INSTDIR\${APP_EXECUTABLE_FILENAME}" -- "%1"'
  WriteRegStr SHCTX "Software\Classes\.ics\OpenWithProgids" "${HAJJAJ_MAIL_CALENDAR_PROGID}" ""

  WriteRegStr SHCTX "${HAJJAJ_MAIL_CAPABILITIES}" "ApplicationName" "Hajjaj Mail"
  WriteRegStr SHCTX "${HAJJAJ_MAIL_CAPABILITIES}" "ApplicationDescription" "Open email links, calendar links and calendar files in Hajjaj Mail."
  WriteRegStr SHCTX "${HAJJAJ_MAIL_CAPABILITIES}\URLAssociations" "mailto" "${HAJJAJ_MAIL_PROGID}"
  WriteRegStr SHCTX "${HAJJAJ_MAIL_CAPABILITIES}\URLAssociations" "webcal" "${HAJJAJ_MAIL_PROGID}"
  WriteRegStr SHCTX "${HAJJAJ_MAIL_CAPABILITIES}\URLAssociations" "webcals" "${HAJJAJ_MAIL_PROGID}"
  WriteRegStr SHCTX "${HAJJAJ_MAIL_CAPABILITIES}\FileAssociations" ".ics" "${HAJJAJ_MAIL_CALENDAR_PROGID}"
  WriteRegStr SHCTX "Software\RegisteredApplications" "Hajjaj Mail" "${HAJJAJ_MAIL_CAPABILITIES}"
  System::Call 'shell32::SHChangeNotify(i 0x08000000, i 0, p 0, p 0)'
!macroend

!macro customUnInstall
  DeleteRegValue SHCTX "Software\RegisteredApplications" "Hajjaj Mail"
  DeleteRegKey SHCTX "${HAJJAJ_MAIL_CAPABILITIES}"
  DeleteRegKey SHCTX "Software\Classes\${HAJJAJ_MAIL_PROGID}"
  DeleteRegKey SHCTX "Software\Classes\${HAJJAJ_MAIL_CALENDAR_PROGID}"
  DeleteRegValue SHCTX "Software\Classes\.ics\OpenWithProgids" "${HAJJAJ_MAIL_CALENDAR_PROGID}"
!macroend

; Windows can briefly lock files, for example while scanning them. The uninstaller
; tries to delete each file once, so keep trying for up to 30 seconds.
!macro customUnInstallSection
  Section "-un.RemoveBusyFiles"
    ${ifNot} ${isUpdated}
      StrCpy $R0 0
      ${While} ${FileExists} "$INSTDIR\*.*"
        ${If} $R0 >= 60
          ${ExitWhile}
        ${EndIf}
        Sleep 500
        RMDir /r "$INSTDIR"
        IntOp $R0 $R0 + 1
      ${EndWhile}
    ${endIf}
  SectionEnd
!macroend
