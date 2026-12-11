#!/usr/bin/env python3
"""Install and enable the MIND Builder Pack into a Blender profile.

    python3 install_pack.py                      # this Mac's normal Blender profile
    python3 install_pack.py --profile /tmp/fresh # a clean, throwaway profile (fresh-install test)
    python3 install_pack.py --only camera,edit   # just some stages
    python3 install_pack.py --dry-run            # print the commands only

Free packages only. Everything comes from extensions.blender.org (GPL-compatible) or ships with
Blender. Paid add-ons in pack.json "paid_flagged" are never installed.
Exit code 0 when every requested add-on is installed and enabled (checked with check_pack.py).
"""
import argparse, json, os, shutil, subprocess, sys

HERE = os.path.dirname(os.path.abspath(__file__))
PACK = next((p for p in (os.path.join(HERE, 'pack.json'), os.path.join(os.path.dirname(HERE), 'pack.json')) if os.path.exists(p)),
            os.path.join(os.path.dirname(HERE), 'pack.json'))  # BlendIt: same folder; skill: parent


def find_blender():
    for c in (os.environ.get('BLENDER'), shutil.which('blender'), os.path.expanduser('~/homebrew/bin/blender'),
              '/opt/homebrew/bin/blender', '/Applications/Blender.app/Contents/MacOS/Blender', '/usr/bin/blender'):
        if c and os.path.exists(c):
            return c
    sys.exit('Blender not found. Set BLENDER=/path/to/blender.')


def run(cmd, env, dry):
    print('$', ' '.join(cmd), flush=True)
    if dry:
        return 0
    r = subprocess.run(cmd, env=env, capture_output=True, text=True)
    out = (r.stdout or '') + (r.stderr or '')
    sys.stdout.write(''.join(l + '\n' for l in out.splitlines() if not l.startswith('PROGRESS')))
    if r.returncode and 'No installable packages' in out:
        return 0  # everything asked for is already installed
    return r.returncode


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--profile', help='Use this folder as the Blender user profile (BLENDER_USER_RESOURCES).')
    ap.add_argument('--only', help='Comma list of stages: build,simulate,light,camera,animate,render,edit')
    ap.add_argument('--blender', help='Path to the Blender binary.')
    ap.add_argument('--pack', default=PACK)
    ap.add_argument('--dry-run', action='store_true')
    a = ap.parse_args()

    pack = json.load(open(a.pack))
    stages = set(a.only.split(',')) if a.only else None
    pick = lambda items: [x for x in items if not stages or x['stage'] in stages]
    exts = [x['id'] for x in pick(pack['extensions'])]
    core = [x['id'] for x in pick(pack['core'])]

    blender = a.blender or find_blender()
    env = dict(os.environ)
    if a.profile:
        os.makedirs(a.profile, exist_ok=True)
        env['BLENDER_USER_RESOURCES'] = os.path.abspath(a.profile)

    if run([blender, '--online-mode', '-c', 'extension', 'sync'], env, a.dry_run):
        sys.exit('extension sync failed (needs internet).')
    failed = []
    if exts:
        # One call installs all (Blender wants a comma-separated list); -s skips the repo refresh.
        if run([blender, '--online-mode', '-c', 'extension', 'install', '-s', '--enable', ','.join(exts)], env, a.dry_run):
            # Retry one by one so a single bad package does not block the rest.
            for e in exts:
                if run([blender, '--online-mode', '-c', 'extension', 'install', '-s', '--enable', e], env, a.dry_run):
                    failed.append(e)
    if core:
        expr = ('import addon_utils, bpy\n'
                f'for m in {core!r}:\n'
                '    addon_utils.enable(m, default_set=True, persistent=True)\n'
                'bpy.ops.wm.save_userpref()\n')
        run([blender, '-b', '--python-expr', expr], env, a.dry_run)
    if a.dry_run:
        return
    check = [blender, '-b', '--python', os.path.join(HERE, 'check_pack.py'), '--', '--pack', a.pack]
    if stages:
        check += ['--only', a.only]
    rc = subprocess.run(check, env=env).returncode
    if failed:
        print('install failed for:', ', '.join(failed))
    sys.exit(rc or (1 if failed else 0))


if __name__ == '__main__':
    main()
