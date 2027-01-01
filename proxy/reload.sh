#!/bin/sh
# nginx relit le certificat toutes les 6 h : un certificat renouvelé est servi sans redémarrage (TM-106)
(while :; do sleep 6h; nginx -s reload; done) &
