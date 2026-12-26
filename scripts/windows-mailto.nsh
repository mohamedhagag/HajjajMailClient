!define HAJJAJ_MAIL_PROGID "HajjajMail.Url.Mailto"
!define HAJJAJ_MAIL_CAPABILITIES "Software\Hajjaj Mail\Capabilities"

!macro customInstall
  WriteRegStr SHCTX "Software\Classes\${HAJJAJ_MAIL_PROGID}" "" "Hajjaj Mail email link"
  WriteRegStr SHCTX "Software\Classes\${HAJJAJ_MAIL_PROGID}" "URL Protocol" ""
  WriteRegStr SHCTX "Software\Classes\${HAJJAJ_MAIL_PROGID}\DefaultIcon" "" '$INSTDIR\${APP_EXECUTABLE_FILENAME},0'
  WriteRegStr SHCTX "Software\Classes\${HAJJAJ_MAIL_PROGID}\shell\open\command" "" '"$INSTDIR\${APP_EXECUTABLE_FILENAME}" -- "%1"'

  WriteRegStr SHCTX "${HAJJAJ_MAIL_CAPABILITIES}" "ApplicationName" "Hajjaj Mail"
  WriteRegStr SHCTX "${HAJJAJ_MAIL_CAPABILITIES}" "ApplicationDescription" "Open email links in Hajjaj Mail."
  WriteRegStr SHCTX "${HAJJAJ_MAIL_CAPABILITIES}\URLAssociations" "mailto" "${HAJJAJ_MAIL_PROGID}"
  WriteRegStr SHCTX "Software\RegisteredApplications" "Hajjaj Mail" "${HAJJAJ_MAIL_CAPABILITIES}"
  System::Call 'shell32::SHChangeNotify(i 0x08000000, i 0, p 0, p 0)'
!macroend

!macro customUnInstall
  DeleteRegValue SHCTX "Software\RegisteredApplications" "Hajjaj Mail"
  DeleteRegKey SHCTX "${HAJJAJ_MAIL_CAPABILITIES}"
  DeleteRegKey SHCTX "Software\Classes\${HAJJAJ_MAIL_PROGID}"
!macroend
