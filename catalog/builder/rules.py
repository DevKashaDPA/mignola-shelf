"""Which GCD series belong in the catalog, and which reading line they go in."""
import re

# Dark Horse in the Grand Comics Database
DARK_HORSE = '/publisher/512/'

SEARCH_TERMS = ['hellboy', 'b.p.r.d', 'bprd', 'abe sapien', 'lobster johnson', 'witchfinder', 'edward grey',
                'baltimore', 'frankenstein', 'joe golem', 'black flame', 'sledgehammer 44', 'koshchei',
                'crimson lotus', 'the visitor', 'mignola', 'rasputin', 'castle full of blackbirds', 'golden crane',
                'black beast', 'ogdru', 'miss truesdale', 'british paranormal', 'house of lost horizons',
                'young hellboy', 'bones of giants', 'silver lantern', 'screw-on', 'foundry', 'sarah jewell',
                'professor bruttenholm', 'liz sherman', 'roger the homunculus', 'johann kraus', 'hecate', 'varvara']

# Never include, never suggest (unless a series id is in config "approved")
EXCLUDE = re.compile(r'Buffy|Babanba|Vampire Boy|Vampire Dance|^Vampires$|Werewolves|Tales of the Vampires|The Strain|'
                     r'Curse of Dracula|Occultist|Sherlock|Guns of Shadow|Criminal Macabre|Disney|Frankenstein Undone|'
                     r'Dick Briefer|Adam Frankenstein|Universal Monsters|Dark Horse Presents|Best of Dark Horse|San Diego|'
                     r'Starman(?!.*Hellboy)|Beach.d|Mad Science', re.I)

# A new series whose name matches this is added automatically; anything else found by search becomes "suggested"
CORE = re.compile(r'Hellboy|B\.?P\.?R\.?D|Abe Sapien|Lobster Johnson|Witchfinder|Sir Edward Grey|Baltimore|Joe Golem|'
                  r'Koshchei|Frankenstein: New World|Frankenstein Underground|Rise of the Black Flame|Miss Truesdale|'
                  r'British Paranormal Society|House of Lost Horizons|Castle Full of Blackbirds|Shadow of the Golden Crane|'
                  r'Rasputin: Voice of the Dragon|Sledgehammer 44|Crimson Lotus|The Visitor: How and Why', re.I)

LINES = [('hellboy and the b.p.r.d', 'Hellboy and the B.P.R.D.'), ('hellboy animated', 'Hellboy Animated'),
         ('itty bitty', 'Itty Bitty Hellboy'), ('young hellboy', 'Young Hellboy'), ('giant robot', 'Giant Robot Hellboy'),
         ('b.p.r.d', 'B.P.R.D.'), ('bprd', 'B.P.R.D.'), ('abe sapien', 'Abe Sapien'), ('lobster johnson', 'Lobster Johnson'),
         ('witchfinder', 'Witchfinder'), ('edward grey', 'Witchfinder'), ('lady baltimore', 'Baltimore'),
         ('baltimore', 'Baltimore'), ('joe golem', 'Joe Golem'), ('frankenstein', 'Frankenstein'), ('koshchei', 'Koshchei'),
         ('rasputin', 'Rasputin'), ('black flame', 'Rise of the Black Flame'), ('sledgehammer', 'Sledgehammer 44'),
         ('visitor', 'The Visitor'), ('crimson lotus', 'Crimson Lotus'), ('miss truesdale', 'Miss Truesdale'),
         ('british paranormal', 'British Paranormal Society'), ('house of lost horizons', 'British Paranormal Society'),
         ('castle full', 'Castle Full of Blackbirds'), ('golden crane', 'Shadow of the Golden Crane'),
         ('hellboy', 'Hellboy'), ('ghost / hellboy', 'Hellboy'), ('ghost/hellboy', 'Hellboy')]


def line_of(name):
    n = name.lower()
    for k, v in LINES:
        if k in n:
            return v
    return 'Related'
