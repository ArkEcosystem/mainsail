#!/usr/bin/env bash

set -e

export PNPM_HOME=$HOME/.pnpm
export PATH=$PATH:$PNPM_HOME/bin

SYSTEM_MARKER=$HOME/.mainsail-system-setup-incomplete
PM2_MARKER=$HOME/.mainsail-pm2-upgrade-incomplete
PM2_UPDATE_MARKER=$HOME/.mainsail-pm2-update-incomplete

#APT Vars
APT_ENV="DEBIAN_FRONTEND=noninteractive NEEDRESTART_MODE=a"

# Typography
style ()
{
    tput "$@" 2>/dev/null || true
}

red=$(style setaf 1)
green=$(style setaf 2)
yellow=$(style setaf 3)
lila=$(style setaf 4)
pink=$(style setaf 5)
blue=$(style setaf 6)
white=$(style setaf 7)
black=$(style setaf 8)

bold=$(style bold)
reset=$(style sgr0)

heading ()
{
    step=$1
    echo "    ${lila}==>${reset}${bold} $1${reset}"
}

success ()
{
    echo "    ${green}==>${reset}${bold} $1${reset}"
}

info ()
{
    echo "    ${blue}==>${reset}${bold} $1${reset}"
}

warning ()
{
    echo "    ${yellow}==>${reset}${bold} $1${reset}"
}

error ()
{
    echo "    ${red}==>${reset}${bold} $1${reset}"
}

installKey ()
{
    local key status
    key=$(mktemp) || return 1
    curl -fsSL "$1" -o "$key.asc" && gpg --dearmor < "$key.asc" > "$key" && sudo install -m 644 "$key" "$2"
    status=$?
    rm -f "$key" "$key.asc"
    return $status
}

aptLockHolder ()
{
    sudo lslocks -rn -o COMMAND,PID,PATH 2>/dev/null | awk '$3 ~ /^\/var\/lib\/(dpkg\/lock(-frontend)?|apt\/lists\/lock)$|^\/var\/cache\/apt\/archives\/lock$/ { print $1 " (pid " $2 ")"; exit }'
}

waitForApt ()
{
    local holder waited=0
    holder=$(aptLockHolder)
    if [ -n "$holder" ] ; then
        warning "Waiting up to 10 minutes for ${holder} to finish using the package manager..."
    fi
    while [ -n "$holder" ] && [ "$waited" -lt 600 ] ; do
        sleep 5
        waited=$((waited + 5))
        holder=$(aptLockHolder)
    done
}

aptGet ()
{
    waitForApt
    sudo $APT_ENV apt-get -o DPkg::Lock::Timeout=60 "$@"
}

pm2Running ()
{
    pgrep -f "God Daemon \(${PM2_HOME:-$HOME/.pm2}\)" > /dev/null
}

runsInPm2 ()
{
    local daemons
    daemons=$(pgrep -d , -f "God Daemon \(${PM2_HOME:-$HOME/.pm2}\)") && pgrep -P "$daemons" -f "@mainsail/$1/bin/run.js" > /dev/null
}

setCoreDefault ()
{
    if ! grep -q "^$1=" "$HOME/.config/mainsail/core/.env" ; then
        mainsail env:set --key="$1" --value="$2"
    fi
}

overwriteAllowed ()
{
    if [ -e "$1" ] && ! cmp -s "$1" "$2" ; then
        warning "$1 differs from the $3."
        read -p "Overwrite it? Keep it only if you changed it yourself [Y/n]: " choice || choice=n
        if [[ "$choice" =~ ^(no|n|N) ]] ; then
            warning "Kept $1. If Mainsail does not work with it, run the installer again and overwrite it."
            return 1
        fi
    fi
}

reportFailure ()
{
    local status=$?
    if [ "$status" -ne 0 ] && [ -n "$step" ]; then
        error "The installation stopped at step: $step"
        error "Fix the problem above and run the installer again to continue."
    fi
}

trap reportFailure EXIT
trap 'exit 130' INT

osCommons() {

if [ "$systemSetUp" = true ] ; then
    return
fi

# Detect OS and version
OS_ID=$( (grep -w "ID" /etc/os-release)  2>/dev/null | cut -d'=' -f2 )
OS_VERSION=$( (grep -w "VERSION_ID" /etc/os-release)  2>/dev/null | cut -d'=' -f2 | tr -d '"' | cut -d. -f1 )
OS_CODENAME=$( (grep -w "VERSION_CODENAME" /etc/os-release)  2>/dev/null | cut -d'=' -f2 )
OS_NAME=$( (grep -w "PRETTY_NAME" /etc/os-release)  2>/dev/null | cut -d'=' -f2 )

# Ubuntu >= 22 or exit
if [ "$OS_ID" == "ubuntu" ] && [ "$OS_VERSION" -ge "22" ]; then
        success "Runnining install on $OS_NAME"
else
        error "Only Ubuntu 22.xx or higher is supported!"
        exit 1
fi

if [ ! -e "$SYSTEM_MARKER" ] && [ ! -e "$PNPM_HOME/bin/pnpm" ] ; then
    echo new > "$SYSTEM_MARKER"
fi
touch "$SYSTEM_MARKER"

newSystem=false
systemUpdates=true
if [ "$(cat "$SYSTEM_MARKER")" = new ] ; then
    newSystem=true
else
    read -p "Also install all pending system updates? This can restart services such as PostgreSQL [y/N]: " choice || choice=""
    if [[ ! "$choice" =~ ^(yes|y|Y) ]] ; then
        systemUpdates=false
    fi
fi

heading "Installing system dependencies..."

waitForApt
sudo $APT_ENV dpkg --configure -a

if [[ $(locale -a | grep ^en_US.UTF-8) ]] || [[ $(locale -a | grep ^en_US.utf8) ]]; then
    if ! $(grep -Eq "(en_US.UTF-8)" "$HOME/.bashrc"); then
        # Setting the bashrc locale
        echo "export LC_ALL=en_US.UTF-8" >> "$HOME/.bashrc"
        echo "export LANG=en_US.UTF-8" >> "$HOME/.bashrc"
        echo "export LANGUAGE=en_US.UTF-8" >> "$HOME/.bashrc"

        # Setting the current shell locale
        export LC_ALL="en_US.UTF-8"
        export LANG="en_US.UTF-8"
        export LANGUAGE="en_US.UTF-8"
    fi
else
        # Install en_US.UTF-8 Locale
        aptGet install locales -yq
        sudo locale-gen en_US.UTF-8
        sudo update-locale LANG=en_US.UTF-8
    if ! $(grep -Eq "(en_US.UTF-8)" "$HOME/.bashrc"); then
        # Setting the current shell locale
        export LC_ALL="en_US.UTF-8"
        export LANG="en_US.UTF-8"
        export LANGUAGE="en_US.UTF-8"

        # Setting the bashrc locale
        echo "export LC_ALL=en_US.UTF-8" >> "$HOME/.bashrc"
        echo "export LANG=en_US.UTF-8" >> "$HOME/.bashrc"
        echo "export LANGUAGE=en_US.UTF-8" >> "$HOME/.bashrc"
    fi
fi

    if [ -e /etc/apt/sources.list.d/nodesource.list ] ; then
        installKey https://deb.nodesource.com/gpgkey/nodesource-repo.gpg.key /usr/share/keyrings/nodesource.gpg || warning "Could not refresh the key of the Node.js repository, keeping the current one."
    fi
    if [ -e /etc/apt/sources.list.d/pgdg.list ] ; then
        installKey https://www.postgresql.org/media/keys/ACCC4CF8.asc /usr/share/keyrings/pgdg.gpg || warning "Could not refresh the key of the PostgreSQL repository, keeping the current one."
    fi
    aptGet update
    aptGet install git curl apt-transport-https bc wget gnupg -yq

success "Installed system dependencies!"

heading "Make sure NTP exists systemwide and it's enabled by default..."
    if ! dpkg-query -W -f='${Status}\n' chrony ntp ntpsec openntpd systemd-timesyncd 2>/dev/null | grep -q "install ok installed" ; then
        aptGet install systemd-timesyncd -yq
    fi
    sudo timedatectl set-ntp on > /dev/null 2>&1 || true

success "Done setting up NTP!"

heading "Installing node.js & npm..."

    sudo rm -rf ~/.npm ~/.cache/node-gyp
    (echo -e "Package: nodejs\nPin: origin deb.nodesource.com\nPin-Priority: 999" | sudo tee /etc/apt/preferences.d/nodesource)
    installKey https://deb.nodesource.com/gpgkey/nodesource-repo.gpg.key /usr/share/keyrings/nodesource.gpg
    (echo "deb [signed-by=/usr/share/keyrings/nodesource.gpg] https://deb.nodesource.com/node_24.x nodistro main" | sudo tee /etc/apt/sources.list.d/nodesource.list)
    aptGet update
    aptGet install nodejs -yq
    if [ ! "$(command -v node)" -ef /usr/bin/node ] ; then
        error "Another Node.js comes first on the PATH: $(command -v node). Mainsail runs on the Node.js 24 installed in /usr/bin: remove the other one or take it off the PATH."
        exit 1
    fi

success "Installed node.js & npm!"

heading "Installing pnpm..."

    sudo npm install -g npm@12
    npm config set allow-scripts=pnpm --location=user
    info "(npm) allow-scripts=pnpm"
    npm install --prefix=~/.pnpm -g pnpm@12
    if ! $(grep -Eq "(PNPM_HOME)" "$HOME/.bashrc"); then
        echo 'export PNPM_HOME=$HOME/.pnpm' >> ~/.bashrc
        echo 'export PATH=$PATH:$PNPM_HOME/bin' >> ~/.bashrc
    elif grep -Fqx 'export PNPM_HOME=~/.pnpm/bin' "$HOME/.bashrc" && grep -Fqx 'export PATH=$PATH:$PNPM_HOME' "$HOME/.bashrc"; then
        sed -i --follow-symlinks -e 's|^export PNPM_HOME=~/\.pnpm/bin$|export PNPM_HOME=$HOME/.pnpm|' -e 's|^export PATH=\$PATH:\$PNPM_HOME$|export PATH=$PATH:$PNPM_HOME/bin|' "$HOME/.bashrc"
    fi
    pnpm config set --global enable-global-virtual-store false
    info "(pnpm) Global Virtual Store: disabled"
    pnpm config set --global --json minimumReleaseAgeExclude '["@mainsail/*"]' 
    info "(pnpm) Global Minimum Release Age: exclude @mainsail/*"

success "Installed pnpm!"

heading "Installing pm2..."

    if ! pm2Running ; then
        pnpm i -g pm2
    fi
    if [ "$newSystem" = true ] || [ ! -d "${PM2_HOME:-$HOME/.pm2}/modules/pm2-logrotate" ] ; then
        pm2 install pm2-logrotate
        pm2 set pm2-logrotate:max_size 500M
        pm2 set pm2-logrotate:compress true
        pm2 set pm2-logrotate:retain 7
    fi

success "Installed pm2!"

heading "Installing program dependencies..."

    aptGet install build-essential python-is-python3 pkg-config libtool autoconf automake libpq-dev jq libjemalloc-dev python3-setuptools -yq

success "Installed program dependencies!"

if [ "$systemUpdates" = true ] ; then
heading "Installing system updates..."

    aptGet update
    aptGet upgrade -yq
    aptGet dist-upgrade -yq
    aptGet autoremove -yq
    aptGet autoclean -yq

success "Installed system updates!"
fi

rm -f "$SYSTEM_MARKER"
systemSetUp=true

}

# Core Server
coreServer() {

heading "Installing Mainsail Core Server..."
# install system deps first
    osCommons

MAINSAIL=$(which mainsail || :)

if [ ! -z "$MAINSAIL" ] ; then
    warning "Cleaning up previous Core Server installations..."
    pnpm rm -g @mainsail/core > /dev/null 2>&1 || true
fi

allowBuild() {
    packages=("@mainsail/evm" "@chainsafe/blst" "bcrypto" "better-sqlite3" "bstring" "lmdb" "msgpackr-extract" "nsfw" "protobufjs")
    params=""
       for package in "${packages[@]}"; do
          params+="--allow-build=\"${package}\" "
       done
}

addCore() {
    packages=(@mainsail/evm chainsafe/blst bcrypto better-sqlite3 bstring lmdb msgpackr-extract nsfw protobufjs)
        params=""
       for package in "${packages[@]}"; do
          params+="--allow-build=${package} "
       done
    while ! pnpm add -g @mainsail/core@${channel:-rc} ${params} ; do
        read -p "Installing Mainsail Core failed, do you want to retry? [y/N]: " choice
            if [[ ! "$choice" =~ ^(yes|y|Y) ]] ; then
                 exit 1
            fi
        done
}

heading "Configuring for custom TestNet ..."
    crypto=$(mktemp)
    curl -fsSL "https://raw.githubusercontent.com/ArkEcosystem/mainsail-network-config/refs/heads/main/testnet/mainsail/crypto.json" -o "$crypto"
    app=$(mktemp)
    curl -fsSL "https://raw.githubusercontent.com/ArkEcosystem/mainsail-network-config/refs/heads/main/testnet/mainsail/app.json" -o "$app"
    peers=$(mktemp)
    curl -fsSL "https://raw.githubusercontent.com/ArkEcosystem/mainsail-network-config/refs/heads/main/testnet/mainsail/peers.json" -o "$peers"
    snapshot=()
    snapshotHash=$(jq -r '.milestones[0].snapshot.snapshotHash // empty' "$crypto")
    if [ -n "$snapshotHash" ] ; then
        snapshot=(--snapshot="https://raw.githubusercontent.com/ArkEcosystem/mainsail-network-config/refs/heads/main/testnet/mainsail/${snapshotHash}.compressed")
    fi
    chainData=$HOME/.local/share/mainsail/core
    newGenesis=$(jq -er '.genesisBlock.block.hash' "$crypto")
    oldGenesis=$(jq -r '.genesisBlock.block.hash // empty' "$HOME/.config/mainsail/core/crypto.json" 2>/dev/null || :)
    if [ -n "$(ls -A "$chainData" 2>/dev/null)" ] && [ "$oldGenesis" != "$newGenesis" ] ; then
        if [ -z "$oldGenesis" ] ; then
            warning "Found chain data in $chainData without a TestNet configuration: if it is from a previous network, the node cannot start with it."
        else
            warning "The TestNet has a new genesis block: the chain data in $chainData is from the previous network, and the node cannot start with it."
        fi
        read -p "Delete the chain data in $chainData? [y/N]: " choice || choice=""
        if [[ "$choice" =~ ^(yes|y|Y) ]]; then
            rm -rf "$chainData"
            success "Deleted the chain data of the previous network."
        else
            warning "Kept the chain data. Remove $chainData before you start the node."
        fi
    fi
    publish=(--crypto="file://$crypto")
    if overwriteAllowed "$HOME/.config/mainsail/core/app.json" "$app" "app.json of the TestNet" ; then
        publish+=(--app="file://$app")
    fi
    if overwriteAllowed "$HOME/.config/mainsail/core/peers.json" "$peers" "peer list of the TestNet" ; then
        publish+=(--peers="file://$peers")
    fi

    channel=rc addCore ${channel}
        mainsail config:publish:custom "${publish[@]}" "${snapshot[@]}" --overwrite
    rm -f "$crypto" "$app" "$peers"
	setCoreDefault MAINSAIL_P2P_HOST 0.0.0.0
	setCoreDefault MAINSAIL_P2P_PORT 4000
	setCoreDefault MAINSAIL_API_TRANSACTION_POOL_HOST 0.0.0.0
	setCoreDefault MAINSAIL_API_TRANSACTION_POOL_PORT 4007
	setCoreDefault MAINSAIL_API_EVM_HOST 0.0.0.0
	setCoreDefault MAINSAIL_API_EVM_PORT 4008
	setCoreDefault MAINSAIL_API_SYNC_ENABLED false

warning "Cleaning up Pnpm cache .."
    pnpm store prune
success "Installed Mainsail Core!"
coreInstalled=true

}

# API Server
apiServer() {

# check and run osCommons() if needed
NPM=$(which npm || :)

if [ -z "$NPM" ] || [ -e "$SYSTEM_MARKER" ] ; then
    osCommons
fi

addApi() {
    while ! pnpm add -g @mainsail/api@${channel:-rc} --allow-build=nsfw ; do
        read -p "Installing Mainsail API failed, do you want to retry? [y/N]: " choice
            if [[ ! "$choice" =~ ^(yes|y|Y) ]] ; then
                 exit 1
            fi
        done
}

heading "Installing PostgreSQL..."

    OS_CODENAME=$( (grep -w "VERSION_CODENAME" /etc/os-release)  2>/dev/null | cut -d'=' -f2 )
    PG_VERSION="18"
    (echo -e "Package: postgresql\nPin: origin apt.postgresql.org\nPin-Priority: 999" | sudo tee /etc/apt/preferences.d/postgresql)
    installKey https://www.postgresql.org/media/keys/ACCC4CF8.asc /usr/share/keyrings/pgdg.gpg
    (echo "deb [signed-by=/usr/share/keyrings/pgdg.gpg] https://apt.postgresql.org/pub/repos/apt ${OS_CODENAME}-pgdg main" | sudo tee /etc/apt/sources.list.d/pgdg.list)
    aptGet update
    waitForApt
    sudo $APT_ENV dpkg --configure -a
    aptGet install postgresql-${PG_VERSION} -yq

success "Installed PostgreSQL!"

pgRun() {
    sudo -u postgres psql -X -q -tA -v ON_ERROR_STOP=1 -v user="$databaseUsername" -v password="$databasePassword" -v database="$databaseName" "$@"
}

readNonempty() {
    prompt=${1}
    answer=""
    while [ -z "${answer}" ] ; do
        read -r -p "${prompt}" answer || [ -n "${answer}" ] || exit 1
        if [[ "$answer" == *[\'\"]* ]] ; then
            error "The configuration cannot store quotes, please enter a value without them." >&2
            answer=""
        fi
    done
    echo "${answer}"
}

# setup postgres username, password and database
databaseUsername=""
databasePassword=""
databaseName=""
read -p "Would you like to configure the database? [y/N]: " choice

if [[ "$choice" =~ ^(yes|y|Y) ]]; then
    heading "Configuring the database..."
    choice=""
    while [[ ! "$choice" =~ ^(yes|y|Y) ]] ; do
        databaseUsername=$(readNonempty "Enter the database username: ")
        databasePassword=$(readNonempty "Enter the database password: ")
        databaseName=$(readNonempty "Enter the database name: ")

        echo "database username: ${databaseUsername}"
        echo "database password: ${databasePassword}"
        echo "database name: ${databaseName}"
        read -p "Proceed? [y/N]: " choice
    done

    userExists=$(pgRun <<< "SELECT 1 FROM pg_roles WHERE rolname = :'user'")
    databaseExists=$(pgRun <<< "SELECT 1 FROM pg_database WHERE datname = :'database'")
    if [[ $userExists == 1 ]]; then
        read -p "The database user ${databaseUsername} already exists, do you want to set its password to the one you entered? [y/N]: " choice
        choice="${choice:=N}"
        if [[ "$choice" =~ ^(yes|y|Y) ]]; then
            pgRun <<< "ALTER USER :\"user\" WITH PASSWORD :'password' CREATEDB;"
        elif ! PGPASSWORD="$databasePassword" psql -X -q -h localhost -U "$databaseUsername" -d postgres -c "SELECT 1" > /dev/null 2>&1 ; then
            error "The password you entered does not work for the database user ${databaseUsername}: run the installer again and enter its current password, or let the installer set the new one."
            exit 1
        fi
    else
        pgRun <<< "CREATE USER :\"user\" WITH PASSWORD :'password' CREATEDB;"
    fi

    if [[ $databaseExists == 1 ]]; then
        read -p "The database ${databaseName} already exists, do you want to delete it with all its data and create an empty one? [y/N]: " choice
        choice="${choice:=N}"
        if [[ "$choice" =~ ^(yes|y|Y) ]]; then
            pgRun <<< "DROP DATABASE :\"database\";"
            pgRun <<< "CREATE DATABASE :\"database\" WITH OWNER :\"user\";"
        elif [[ "$choice" =~ ^(no|n|N) ]]; then
            pgRun <<< "ALTER DATABASE :\"database\" OWNER TO :\"user\";"
            dataExists=$(pgRun -d "$databaseName" <<< "SELECT 1 FROM pg_tables WHERE schemaname = 'public' LIMIT 1")
            if [[ $dataExists == 1 ]]; then
                warning "Data dependencies found. Transfering ownership to ${databaseUsername} ... "
                pgRun -d "$databaseName" <<< "SELECT format('ALTER TABLE public.%I OWNER TO %I', tablename, :'user') FROM pg_tables WHERE schemaname = 'public' \gexec"
            fi
        fi
    else
        pgRun <<< "CREATE DATABASE :\"database\" WITH OWNER :\"user\";"
    fi
fi

heading "Installing Mainsail API Server..."

API=$(which mainsail-api || :)

if [ ! -z "$API" ] ; then
    warning "Cleaning up previous API Server installations..."
    pnpm rm -g @mainsail/api > /dev/null 2>&1 || true
fi

    channel=rc addApi ${channel}
    if [ -e "$HOME/.config/mainsail/api/.env" ] ; then
        apiConfig=$(mktemp -d)
        MAINSAIL_PATH_CONFIG=$apiConfig mainsail-api config:publish
        if overwriteAllowed "$HOME/.config/mainsail/api/app.json" "$apiConfig/api/app.json" "app.json of the API version just installed" ; then
            cp "$apiConfig/api/app.json" "$HOME/.config/mainsail/api/app.json"
        fi
        rm -rf "$apiConfig"
    else
        mainsail-api config:publish --reset
    fi
    if [ -n "$databaseName" ] ; then
	mainsail-api env:set --key=MAINSAIL_DB_USERNAME --value="${databaseUsername}"
	mainsail-api env:set --key=MAINSAIL_DB_PASSWORD --value="${databasePassword}"
	mainsail-api env:set --key=MAINSAIL_DB_DATABASE --value="${databaseName}"
    else
        warning "The database is not configured: the database settings in ~/.config/mainsail/api/.env stay as they are."
    fi

warning "Cleaning up Pnpm cache .."
    pnpm store prune
success "Installed Mainsail API Server!"
apiInstalled=true

#add API capabilities to Core
read -p "Are you going to run the backend Core server on the same node? [y/N]: " choice

if [[ "$choice" =~ ^(yes|y|Y) ]]; then
    coreServer
heading "Configuring ..."

    if [ -n "$databaseName" ] ; then
	mainsail env:set --key=MAINSAIL_DB_USERNAME --value="${databaseUsername}"
	mainsail env:set --key=MAINSAIL_DB_PASSWORD --value="${databasePassword}"
	mainsail env:set --key=MAINSAIL_DB_DATABASE --value="${databaseName}"
    else
        warning "The database is not configured: the database settings in ~/.config/mainsail/core/.env stay as they are."
    fi
	mainsail env:set --key=MAINSAIL_API_SYNC_ENABLED --value=true

success "Configured ..."
else
    warning "Please refer to documentation on confiruging Core with remote API Server!"
fi
}

upgradePm2() {

if [ ! -e "$PM2_MARKER" ] ; then
    pm2Upgrade=$(pnpm outdated -g pm2 --format json 2>/dev/null | jq -r '.pm2 // empty | "\(.current) to \(.latest)"' 2>/dev/null) || pm2Upgrade=""
    if [ -z "$pm2Upgrade" ] ; then
        return
    fi

    read -p "pm2 can be upgraded from ${pm2Upgrade}. Upgrade it now? This restarts pm2 and the processes it runs [y/N]: " choice || choice=""
    if [[ ! "$choice" =~ ^(yes|y|Y) ]] ; then
        return
    fi
    touch "$PM2_MARKER"
fi

heading "Upgrading pm2..."
    pm2Apps=""
    if pm2Running ; then
        pm2List=$(pm2 jlist)
        pm2Apps=$(tail -n 1 <<< "$pm2List" | jq -e '[.[] | select(.pm2_env.pmx_module != true)] | length')
    fi
    pnpm i -g pm2
    if [ "${pm2Apps:-0}" -gt 0 ] ; then
        touch "$PM2_UPDATE_MARKER"
    elif [ -n "$pm2Apps" ] ; then
        pm2 kill
    fi
    rm -f "$PM2_MARKER"
success "Upgraded pm2!"
}

restartPm2() {

if [ ! -e "$PM2_UPDATE_MARKER" ] ; then
    if ! { [ "$coreInstalled" = true ] && runsInPm2 core ; } && ! { [ "$apiInstalled" = true ] && runsInPm2 api ; } ; then
        return
    fi

    read -p "Mainsail is still running from the files this run replaced. Restart it now? This restarts pm2 and the processes it runs [y/N]: " choice || choice=""
    if [[ ! "$choice" =~ ^(yes|y|Y) ]] ; then
        return
    fi
    touch "$PM2_UPDATE_MARKER"
fi

heading "Restarting pm2..."
    pm2 update
    rm -f "$PM2_UPDATE_MARKER"
    pm2Restarted=true
success "Restarted pm2!"
}

replacedNotice ()
{
    if [ "$2" = true ] && pgrep -f "@mainsail/$1/bin/run.js" > /dev/null ; then
        if ! runsInPm2 "$1" ; then
            warning "$3 is still running from the files this run replaced: restart it to run the version just installed."
        elif [ "$pm2Restarted" != true ] ; then
            warning "$3 is still running from the files this run replaced: restart it with 'pm2 update', which restarts pm2 and the processes it runs."
        fi
    fi
}

usage() {
 echo "Usage: $0 [FLAGS]"
 echo "Flags:"
 echo " --api Install API Server"
 echo " ${red}${bold}-- NO FLAGS for plain Core install! --${reset}"
}

handle_flags() {
  while [ $# -gt 0 ]; do
    case $1 in
      -h | --help |?)
        usage
        exit 0
        ;;
      --api)
        installApi=true
        ;;
      *)
        echo "Invalid flags: $1" >&2
        usage
        exit 1
        ;;
    esac
    shift
  done
}

installApi=false
handle_flags "$@"

if [ "$installApi" = true ] ; then
    apiServer
else
    coreServer
fi

upgradePm2
restartPm2

replacedNotice core "$coreInstalled" "Mainsail Core"
replacedNotice api "$apiInstalled" "The Mainsail API"

if [ -e /var/run/reboot-required ] ; then
    warning "Some system updates need a restart: run 'sudo reboot' before you start Mainsail."
fi

exec "$BASH"
