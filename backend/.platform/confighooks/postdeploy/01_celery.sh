#!/bin/bash
# Configuration deployments (e.g. a new environment property in the EB console) restart
# the web app but NOT the Celery services, which read /opt/elasticbeanstalk/deployment/env
# only when they start. Without this they keep running with the old settings.
# Same steps as the app-deploy hook.
set -e
exec bash /var/app/current/.platform/hooks/postdeploy/01_celery.sh
