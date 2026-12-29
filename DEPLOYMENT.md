# Telegram Simple Bot Deployment

## Что Это За Приложение

`telegram-simple-bot` - это Telegram game-bot с встроенным web-сервером.

Основные части приложения:

- Telegram bot на `aiogram`.
- Игровая логика и пользователи через общий `GameController`.
- SQLite-базы для приложения, ресурсов и аналитики.
- Встроенный `aiohttp` web-сервер для отдачи страниц по домену.
- API web-сервера, использующее те же модели, что и Telegram bot.
- HTTPS-сертификат Let's Encrypt, создаваемый через `certbot` при старте.

Web-сервер и Telegram bot запускаются в одном Python-процессе и используют общие модели.

## Что Хранится Вне Docker

На backend-сервере данные нужно хранить вне контейнера:

- `~/telegram-simple-bot/db` - SQLite-базы.
- `~/telegram-simple-bot/certs` - SSL-сертификаты Let's Encrypt.
- `~/telegram-simple-bot/data/app_config_prod.json` - production-конфиг.
- `web/webroot` в директории репозитория - статические файлы web-сервера, смонтированные в контейнер как volume.

Контейнер можно пересоздавать, данные при этом сохранятся. После обновления `web/webroot` достаточно перезапустить контейнер без пересборки Docker-образа.

## Подготовка Директорий

```bash
mkdir -p ~/telegram-simple-bot/db
mkdir -p ~/telegram-simple-bot/certs
mkdir -p ~/telegram-simple-bot/data
```

## Получение Репозитория

```bash
git clone --depth=1 --single-branch --no-tags <YOUR_REPO_URL> telegram-simple-bot-repo
cd telegram-simple-bot-repo
```

Клон для деплоя загружает только последний коммит выбранной ветки. Для существующего полного клона ограничение глубины само по себе не освобождает место, уже занятое объектами Git. Чтобы получить чистый клон с одним коммитом на диске, клонируйте репозиторий заново в отдельный каталог.

## Production Конфиг

Создай production-конфиг из примера:

```bash
cp data/app_config_prod_example.json ~/telegram-simple-bot/data/app_config_prod.json
nano ~/telegram-simple-bot/data/app_config_prod.json
```

Минимально нужно заменить:

```json
{
  "application": {
    "admins": ["YOUR_TELEGRAM_USERNAME"],
    "token": "YOUR_TELEGRAM_BOT_TOKEN",
    "app_url": "https://YOUR_DOMAIN/rubber/",
    "short_game_name": "YOUR_SHORT_GAME_NAME"
  }
}
```

В секции `web_server.ssl` замени домен и email:

```json
{
  "enabled": true,
  "port": 8443,
  "cert_file": "web/certs/live/YOUR_DOMAIN/fullchain.pem",
  "key_file": "web/certs/live/YOUR_DOMAIN/privkey.pem",
  "common_name": "YOUR_DOMAIN",
  "email": "YOUR_EMAIL",
  "webroot": "web/webroot",
  "alt_names": [
    "YOUR_DOMAIN"
  ],
  "renew_before_days": 30,
  "letsencrypt_enabled": true,
  "create_self_signed": false,
  "close_http_after_ssl_start": false
}
```

Приложение внутри Docker всегда слушает все интерфейсы контейнера.
Внешний IP не нужно указывать в конфиге. Домен указывается только в `app_url`, `common_name`, `alt_names` и `domains`.

Пути к базам в конфиге должны оставаться такими:

```json
{
  "db_uri": "db/application.db",
  "db_resources_uri": "db/resources.db",
  "db_analytic_uri": "db/analytic.db"
}
```

Внутри контейнера `/app/db` будет смонтирован на внешний каталог `~/telegram-simple-bot/db`.

## Сборка Docker-Образа

Из директории репозитория:

```bash
docker build -t telegram-simple-bot:latest .
```

## Запуск Контейнера

Автоматический деплой из директории репозитория:

```bash
./deploy_backend.sh
```

Перед получением ветки origin и обновлением через `git merge --ff-only` скрипт очистит неиспользуемый кэш сборки Docker через `docker builder prune -af`. После обновления глубина истории развёрнутой ветки снова устанавливается в один коммит. Объекты предыдущих обновлений могут оставаться на диске до штатной очистки Git. Каталог `.git` исключён из контекста сборки Docker.

Образ собирается на `python:3.14-slim-trixie` (Python 3.14, Debian 13). Тег минорной версии получает исправления безопасности Python и Debian при каждой пересборке, то есть при каждом запуске скрипта. Зависимости в `requirements.txt` — только прямые, с закреплёнными версиями; `certbot` тоже закреплён там.

В контекст сборки не попадают локальные конфиги `data/app_config_*.json` (кроме примеров), `web/certs` и `web/webroot`, см. `.dockerignore`. Токен бота и ключи сертификатов не запекаются в образ: конфиг, сертификаты и файлы сайта монтируются в контейнер при запуске.

Скрипт собирает образ до замены контейнера и ждёт три успешных локальных HTTPS-запроса
к `/api/health` за две минуты. При сбое сборки текущий контейнер продолжает работать.
При ошибке запуска скрипт возвращает Git к коммиту перед обновлением и пересобирает его.
До проверки новой версии скрипт сохраняет остановленный контейнер под именем с суффиксом
`-rollback`. Если пересборка или запуск старой версии не удались, скрипт возвращает этот контейнер
с прежними параметрами и томами. Если Git уже обновлён до запуска скрипта, при сбое сразу
возвращается прежний контейнер. При этом статика, смонтированная из клона, соответствует его HEAD.
Откат кода не отменяет изменения схемы или содержимого БД. При успешном обновлении сохраняется
`docker image prune -af`, который затрагивает все неиспользуемые образы хоста.
Скрипт завершается сам. Для просмотра логов выполните `docker logs -f telegram-simple-bot`.

Папка `web/webroot` из директории репозитория монтируется в контейнер как `/app/web/webroot`. Поэтому статические файлы можно обновлять отдельно от Docker-образа:

```bash
git pull
docker restart telegram-simple-bot
```

Если нужно смонтировать другой каталог со статикой, перед запуском деплоя можно задать `WEBROOT_DIR`:

```bash
WEBROOT_DIR=/srv/telegram-simple-bot/webroot ./deploy_backend.sh
```

Ручной запуск:

```bash
docker run -d \
  --name telegram-simple-bot \
  --restart unless-stopped \
  -p 80:8080 \
  -p 443:8443 \
  -e CONFIG=prod \
  -v ~/telegram-simple-bot/db:/app/db \
  -v ~/telegram-simple-bot/certs:/app/web/certs \
  -v "$(pwd)/web/webroot:/app/web/webroot" \
  -v ~/telegram-simple-bot/data/app_config_prod.json:/app/data/app_config_prod.json:ro \
  telegram-simple-bot:latest
```

## Проверка Запуска

Посмотреть логи:

```bash
docker logs -f telegram-simple-bot
```

Нормальный первый запуск сертификата:

1. Приложение запускает HTTP на `8080`, снаружи это порт `80`.
2. `certbot` создает challenge-файл в `web/webroot/.well-known/acme-challenge`.
3. Let's Encrypt проверяет `http://YOUR_DOMAIN/.well-known/acme-challenge/...`.
4. После успешной проверки certbot создает `web/certs/live/YOUR_DOMAIN/fullchain.pem` и `privkey.pem`.
5. Приложение запускает HTTPS на `8443`, снаружи это порт `443`.

Ожидаемые сообщения web-сервера и сертификата:

```text
.web_server started on 0.0.0.0:8080
.certificate_manager checking certificate: cert=web/certs/live/YOUR_DOMAIN/fullchain.pem, key=web/certs/live/YOUR_DOMAIN/privkey.pem
.certificate_manager certificate is not ready: certificate file is missing
.certificate_manager requesting Let's Encrypt certificate for YOUR_DOMAIN
.certificate_manager Let's Encrypt certificate request completed
.certificate_manager certificate renewed and valid until ...
.certificate_manager SSL context is ready
.web_server HTTPS started on 0.0.0.0:8443
```

Проверить файлы баз:

```bash
ls -la ~/telegram-simple-bot/db
```

Проверить сертификаты:

```bash
ls -la ~/telegram-simple-bot/certs/live/YOUR_DOMAIN
```

Должны появиться:

```text
application.db
resources.db
analytic.db
fullchain.pem
privkey.pem
```

## Проверка HTTP/HTTPS

Health endpoint:

```bash
curl http://localhost:8080/api/health
```

HTTP должен оставаться включенным, потому что Let's Encrypt проверяет домен через порт `80`.

Проверка HTTPS:

```bash
curl https://YOUR_DOMAIN/api/health
```

## Остановка И Удаление Контейнера

```bash
docker stop telegram-simple-bot
docker rm telegram-simple-bot
```

Внешние данные при этом не удаляются.

## Управление из Telegram

В личном чате с ботом откройте `/admin`. Команды в моноширинном тексте можно копировать.
Кнопки открывают аналитику, статистику, дашборд и HTTPS-адрес `/api/health`.
Бот сверяет username с `application.admins` без @. Перед выполнением задания сервис на ВМ
дополнительно получает текущий username личного чата через Telegram getChat.
При смене username сразу обновите список администраторов. Освободившееся имя может занять другой человек.

- `/deploy` запрашивает одноразовое подтверждение на две минуты. Ветка фиксируется при установке.
- `/backup` запускает копирование трёх баз. Все ручные и плановые копии имеют общий лимит.
- `/deploy_status` показывает последние результаты обеих операций. Подробности остаются в journald.

### Установка на ВМ

Используйте отдельный чистый клон на нужной ветке origin. Пользователь, запускающий установку,
должен иметь доступ к Docker, Git без интерактивного ввода, файлам SQLite и каталогу данных.
Требуются Linux с systemd, /usr/bin/python3 с sqlite3, curl, git, Docker, Google Cloud CLI и
[age 1.3 или новее](https://github.com/FiloSottile/age/releases/tag/v1.3.0) с поддержкой age1pq.
Для gcloud настройте на хосте учётную запись с правами storage.objects.list для бакета и
storage.objects.create, get, delete для объектов в выделенном префиксе. Не передавайте ключи контейнеру.
Установка проверяет поддержку публичного ключа. Для production нужен действующий HTTPS-сертификат
на домене из application.app_url, порт 443 на хосте.

Запустите из клона с этой версией скриптов. Если данные лежат в другом каталоге, предварительно
выполните `export DATA_DIR=/абсолютный/путь`. По умолчанию каталог равен ~/telegram-simple-bot.

```bash
cd ~/telegram-simple-bot-repo
./ops/install.sh
./deploy_backend.sh
sudo systemctl start telegram-bot@backup.service
systemctl status telegram-bot-queue.path telegram-bot-backup.timer
sudo journalctl -u telegram-bot@backup.service -u telegram-bot@queue.service -n 80
```

Скрипт устанавливает копию обработчика в $DATA_DIR/ops. После изменений файлов ops или смены
ветки повторите установку. Бот публикует запросы в $DATA_DIR/requests и читает $DATA_DIR/status.
В контейнер не передаются Docker socket, .git и учётные данные облака. Ручной запуск, очередь
и плановое копирование используют общий файловый замок. Задания одного типа в очереди объединяются.
Таймер запускает копирование ежедневно в 03:00 UTC (08:00 в Алматы) и догоняет пропуск после включения ВМ.
Для проверки вручную можно запустить `python3 ops/worker.py backup`.

### Резервные копии и восстановление

В бакете Google Cloud Storage `novusis-data` включено публичное чтение. По этому пути
размещаются только зашифрованные архивы. Имена, размеры и время создания объектов видны публично.

```text
gs://novusis-data/backups/telegram-simple-bot/prod/sqlite-<дата UTC>.tar.gz.age
```

Один архив содержит снимки db_uri, db_resources_uri и db_analytic_uri из production-конфига.
SQLite Backup API учитывает WAL. Каждая база копируется последовательно и проходит integrity_check.
Между базами возможна небольшая разница во времени. Незакоммиченные данные, файлы бенчмарков,
конфиг и сертификаты в архив не входят. Оставьте на диске место для снимков и двух архивов.
После загрузки gcloud сверяется контрольная сумма. Только после этого удаляются старые объекты
с точным шаблоном имени до трёх последних. При ошибке удаления возможен временный избыток до
следующего успешного запуска. Не включайте версионирование бакета, если нужно физически удалять старые версии.

Приватный ключ храните вне репозитория и ВМ, с отдельной защищённой копией. Без него восстановление
невозможно. Файл ops/recipient.txt содержит только публичный ключ. На доверенной машине выполните
следующие команды, подставив имя архива из списка.

```bash
umask 077
mkdir -p restore && cd restore
prefix=gs://novusis-data/backups/telegram-simple-bot/prod
gcloud storage ls "$prefix/"
gcloud storage cp "$prefix/ИМЯ_АРХИВА" backup.age
age -d -i ~/.config/novusis/telegram-backup.agekey -o backup.tar.gz backup.age
tar -xzf backup.tar.gz
for file in db/*.db; do sqlite3 "$file" 'PRAGMA integrity_check;'; done
```

Дождитесь ok для каждой базы. Перед заменой остановите таймер, обработку очереди и контейнер,
дождитесь окончания текущих работ, сохраните исходный каталог db вместе с WAL и SHM.
Перенесите проверенные базы в чистый каталог с прежними правами, сохранив остальные нужные файлы
из исходного каталога. Старые файлы -wal и -shm к восстановленным базам не подмешивайте.
Запустите контейнер, проверьте данные, /api/health и снова включите очередь и таймер.

## Локальный Запуск Только Telegram-Бота

Для локальной разработки используется `data/app_config_local.json`.

Он не коммитится в git и должен содержать токен тестового Telegram-бота.

Запуск:

```bash
make run_local
```

В локальном конфиге web-сервер и SSL выключены.

## Важные Порты

- `80` - внешний HTTP, проброшен в контейнерный `8080`; нужен для Let's Encrypt.
- `443` - внешний HTTPS, проброшен в контейнерный `8443`.
- `8080` - HTTP внутри контейнера.
- `8443` - HTTPS внутри контейнера.

Если сервер находится за firewall, открой нужные порты.

## Важные Файлы

- `data/app_config_prod_example.json` - пример production-конфига.
- `data/app_config_local.json` - локальный конфиг, не коммитится.
- `web/web_server.py` - web-сервер.
- `web/certificates.py` - проверка и выпуск HTTPS-сертификата.
- `simple_game.py` - общая игровая модель для Telegram и web.
- `models/database.py` - SQLite manager и буферная аналитика `info`.

## Rubber WebGL

Сервер отдаёт HTML по `/rubber/`, `/rubber` и `/rubber/index.html` на домене API.
Сохраните существующий HTTPS-адрес в `application.app_url` и BotFather.
В `application.web_server` можно задать следующие параметры.

```json
{
  "rubber_assets_url": "https://storage.googleapis.com/novusis-data/rubber/webgl",
  "rubber_release": ""
}
```

Это также значения по умолчанию для существующего production-конфига. При первом
переходе разверните обновлённый сервер после публикации сборки. Затем при открытии
игры сервер проверяет `latest.html` не чаще раза в 30 секунд. При сбое он сохраняет
последнюю рабочую страницу в памяти, при холодном старте отвечает 503 с Retry-After.
Браузер загружает файлы версии напрямую. Для отката задайте `rubber_release`
именем каталога, например `0.3.7-c75aba2ab94b1fa9`, и перезапустите сервер.
Для возврата к автообновлениям очистите значение и перезапустите.

Для CDN или другого хранилища скопируйте дерево релизов и смените `rubber_assets_url`.
Адрес должен быть доверенным HTTPS-источником. Любой с правом записи туда может
заменить код игры на домене API. Боту нужны только публичные GET без ключей.
Разрешите CORS GET/HEAD для точного origin игры. При локальной отладке можно задать
пустой `rubber_assets_url` и положить обычный Unity-билд в `web/webroot/rubber/`.

## Treasure Trip через Tailscale

На обоих Linux-хостах выполните `sudo tailscale up` в одной сети Tailscale.
Проверьте `tailscale status` и `tailscale ip -4`. Нужен обычный сетевой интерфейс
`tailscale0`. Токены ботов остаются на своих машинах. Не записывайте Telegram initData в логи.

### Доступ в tailnet

В [политике доступа](https://tailscale.com/docs/reference/syntax/grants) разрешите
порту TCP 8096 игровой машины принимать запросы от веб-машины. Пример элемента
массива `grants` для веб-машины 100.108.77.90 и игры 100.94.152.14

```json
{"src":["100.108.77.90"],"dst":["100.94.152.14"],"ip":["tcp:8096"]}
```

Если адреса изменятся, проверьте также оба скрипта setup-trip.py. Разрешения суммируются. Проверьте широкие правила ACL и grants,
включая исходное разрешение для всех, сохранив нужный доступ администраторов.
Диапазон 100.64.0.0/10 также используют провайдеры. Проверьте маршрут к игровому
IP до передачи данных игроков. На хосте ограничьте пересылку от Docker к этому
IP и порту интерфейсом tailscale0, чтобы при потере VPN трафик не уходил через WAN.

### Первое подключение

Выполните одну и ту же команду по очереди в двух серверных клонах. Используйте
пользователя, который обычно запускает деплой, и тот же DATA_DIR. Скрипт проверяет
локальный Tailscale IP, сохраняет старый конфиг в `~/.local/state/<проект>/`,
добавляет только отсутствующее или пустое значение и запускает штатный деплой.
Другой непустой URL потребует ручной проверки.

```bash
git pull --ff-only && ./ops/setup-trip.py
```

Если контейнер уже существует, скрипт определяет DATA_DIR по подключённому
каталогу /app/db и сверяет путь к конфигу. Явный DATA_DIR должен совпадать
с подключениями контейнера. Для нестандартного имени укажите APP_NAME.
При расхождении проверьте пути через Docker перед повторным запуском.

1. Сначала в **treasure-trip** на 100.94.152.14. В `application.mini_app_url`
   будет записано `https://novusis.ddns.net/trip/`. Скрипт проверит локальный API
   и включит [Tailscale Serve](https://tailscale.com/docs/reference/tailscale-cli/serve)
   для TCP 8096. Для Serve могут потребоваться права sudo. Порт не должен быть
   занят другой службой Serve. Не включайте Funnel.
2. Затем в **telegram-simple-bot** на 100.108.77.90. Скрипт проверит маршрут и
   ответ игры, запишет `http://100.94.152.14:8096/trip/play` в
   `application.web_server.trip_endpoint`. `application.app_url` для Rubber сохраняется.
   При пустом trip_endpoint страница доступна, а запросы к игре получают 503.

Повторная проверка после обновления — `./ops/check-trip.sh` на веб-хосте.
Проверка использует конфигурацию запущенного контейнера, проверяет маршрут,
POST из контейнера, публичную страницу и запрос к публичному шлюзу без данных
Telegram (ожидается 401). При нестандартной установке задайте `APP_NAME` и
`TRIP_PUBLIC_URL`. Если хост видит игру, а контейнер нет, проверьте маршрутизацию
и FORWARD между Docker и tailscale0. Сохраните ограничения доступа к другим портам.

В BotFather для @treasure_trip_bot укажите `https://novusis.ddns.net/trip/`.
Откройте игру из Telegram и проверьте сохранение после хода. Статика находится
в `web/webroot/trip/`. Это основной каталог клиента. В соседнем клоне treasure-trip можно создать
локальную ссылку `mini` на него для демо и экспорта моделей из Blender. Базы и конфиги остаются вне webroot.
Для отключения удалите значение trip_endpoint, перезапустите веб-контейнер и
выполните `sudo ./ops/trip-serve.sh disable` на игровом хосте.

### Загрузка клиента Treasure Trip

Начиная с версии 0.5.19 вместе с файлами клиента обновите процесс веб-сервера.
Браузер запоминает ошибки импорта до закрытия страницы. Для повтора сервер отдаёт те же
скрипты по пути `/trip/_retry/<номер>/<путь>.js`. Проверьте, что
`/trip/_retry/1/vendor/three.module.min.js` возвращает JavaScript с кодом 200.

HTML проверяется при каждом открытии. Для JS и CSS с единственным параметром `?v=<число>`
браузер хранит ответ сутки. При изменении файла обновите его версию во всех импортах
и ссылки на изменённые родительские модули вплоть до `index.html`.
Запросы к `/trip/play` в кэш не попадают.
