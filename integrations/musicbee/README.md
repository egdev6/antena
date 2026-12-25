# Complemento de Antena para MusicBee

Comparte el estado, el título, el artista, el álbum y la portada de la pista actual con **Ahora suena**. Solo acepta lecturas HTTP desde el mismo Windows (`127.0.0.1`); no reproduce audio, no controla MusicBee, no publica rutas de archivos y no se conecta a Internet. Un anfitrión de prueba de 32 bits comprueba el complemento compilado. **Todavía no se ha probado con MusicBee real.**

## Compilar

Desde la raíz del repositorio, en Windows:

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\integrations\musicbee\build.ps1
```

O desde WSL:

```bash
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "$(wslpath -w "$PWD/integrations/musicbee/build.ps1")"
```

El script usa el compilador de .NET Framework incluido en Windows; no necesita SDK ni paquetes. La DLL queda en `integrations/musicbee/build/mb_AntenaNowPlaying.dll`. De momento hay que compilarla; no se ofrece una descarga.

## Instalar y configurar

1. Cierra MusicBee y copia solo `mb_AntenaNowPlaying.dll` a su carpeta `Plugins`:
   - **Instalador:** la carpeta `Plugins` del programa, normalmente `C:\Program Files (x86)\MusicBee\Plugins`.
   - **Microsoft Store:** `%LOCALAPPDATA%\Packages\50072StevenMayall.MusicBee_kcr266et74avj\LocalCache\Roaming\MusicBee\Plugins`. Créala si no existe; la carpeta del programa es de solo lectura.

   También puedes comprimir la DLL en un ZIP y elegirlo en **Editar › Preferencias › Complementos › Añadir complemento**.
2. Abre MusicBee y habilita **Antena Ahora suena** en **Editar › Preferencias › Complementos**.
3. En Antena (en el mismo Windows), ve a **Widgets › Ahora suena**, elige **MusicBee** y guarda la URL `http://127.0.0.1:8080`. No añadas `/nowplaying`.

Si el puerto está ocupado, crea `AntenaNowPlaying.port` en la carpeta de datos de MusicBee, no en `Plugins`: `%APPDATA%\MusicBee` con el instalador o `%LOCALAPPDATA%\Packages\50072StevenMayall.MusicBee_kcr266et74avj\LocalCache\Roaming\MusicBee` con Microsoft Store. Escribe solo un puerto libre del 1024 al 65535, por ejemplo `8081`. Reinicia MusicBee o deshabilita y vuelve a habilitar el complemento; luego cambia la URL en Antena. Si falta el archivo o su contenido no es válido, se usa el puerto 8080. Si no puede abrir el puerto, el complemento deja un aviso en el registro de MusicBee.

Para retirarlo, deshabilita el complemento, cierra MusicBee y borra la DLL de `Plugins` y el archivo de puerto si lo creaste. En Antena, elige otra fuente o **Desactivado**.
